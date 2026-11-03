import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
const db = new PGlite()
after(() => db.close())
await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL AS $$ SELECT NULL::uuid $$;")
const base = await fs.readFile('supabase/migrations/20260513_initial_schema.sql', 'utf8')
await db.exec(base.slice(0, base.indexOf('-- REALTIME CONFIG')))
await db.exec((await fs.readFile('supabase/migrations/20260529_mg1_hardware_failover.sql', 'utf8')).replace(/^ALTER PUBLICATION.*$/gm, ''))
for (const file of ['20261012_live_data_integrity.sql', '20261025_sop_operations.sql', '20261027_verified_print_workflow.sql', '20261027170000_multi_printer_dispatch.sql', '20261028090000_staff_print_completion.sql', '20261029090000_printer_queue_readiness.sql', '20261029110000_staff_selected_print_dispatch.sql','20261029130000_printing_lane_output_confirmation.sql']) await db.exec(await fs.readFile('supabase/migrations/' + file, 'utf8'))
const admin = randomUUID(), service = (await db.query("SELECT id FROM services WHERE slug='printing'")).rows[0].id
await db.query('INSERT INTO auth.users VALUES($1)', [admin]); await db.query("INSERT INTO profiles(id,role) VALUES($1,'admin')", [admin])
await db.exec('UPDATE queue_settings SET active_servers=2')
const run = (sql, args = []) => db.query(sql, args)
async function fixture(count = 1, finishing = 'None', reset = true) {
  await db.exec("UPDATE queue_settings SET walkin_algorithm='dispatch',scheduled_algorithm='dispatch'")
  if (reset) await db.exec("UPDATE orders SET status='cancelled' WHERE status IN('pending','queued','processing','finishing')")
  const id = randomUUID(), files = []
  await run("INSERT INTO orders(id,service_id,source,service_options,total_price,estimated_duration_minutes,is_paid,ticket_released_at) VALUES($1,$2,'kiosk',$3,10,5,true,now())", [id, service, JSON.stringify({Finishing: finishing, Copies: 1, 'Transaction Type':'walk-in'})])
  await run("INSERT INTO queue_entries(order_id,status) VALUES($1,'waiting')", [id])
  for (let i = 0; i < count; i++) { const file = randomUUID(); files.push(file); await run("INSERT INTO order_files(id,order_id,file_name,file_type,file_size,storage_bucket,storage_path) VALUES($1,$2,'fixture.pdf','application/pdf',10,'order-files','fixture')", [file, id]) }
  return { id, files }
}
async function claim(order, file = order.files[0], reprint = null, printer = 'Fixture printer', capacity = 2) {
  const id = randomUUID(), key = createHash('sha256').update(JSON.stringify([order.id,file,'all',1,reprint])).digest('hex')
  await run("SELECT claim_order_print($1,$2,$3,$4,$5,$6,'all',1,$7,$8)", [id, order.id, file, printer, key, admin, reprint, capacity])
  return id
}
const evidence = (id, patch = {}) => ({requestId:id,printerName:'Fixture printer',jobId:17,state:'completed',completionSource:'windows-event-307',...patch})
const status = async order => (await run('SELECT * FROM orders WHERE id=$1', [order.id])).rows[0]
async function complete(id) { await run('SELECT accept_order_print($1,$2)', [id,JSON.stringify(evidence(id))]); await run("SELECT observe_order_print($1,'completed',$2)", [id,JSON.stringify(evidence(id))]) }

test('upgrades are repeatable and retain the existing payment data contract', async () => { for(const file of ['20261027_verified_print_workflow.sql','20261027170000_multi_printer_dispatch.sql','20261028090000_staff_print_completion.sql','20261029090000_printer_queue_readiness.sql','20261029110000_staff_selected_print_dispatch.sql','20261029130000_printing_lane_output_confirmation.sql']) await db.exec(await fs.readFile('supabase/migrations/'+file,'utf8')); assert.equal((await run('SELECT print_workflow_version() AS v')).rows[0].v,6); assert.equal((await run('SELECT kiosk_data_contract_version() AS v')).rows[0].v,3) })

test('staff can print the selected later order and file while the first eligible order remains waiting',async()=>{
  const first=await fixture(),selected=await fixture(2,'None',false)
  await run("UPDATE orders SET created_at=now()-interval '20 minutes',ticket_released_at=now()-interval '20 minutes' WHERE id=$1",[first.id])
  assert.equal((await run('SELECT next_sop_order() AS id')).rows[0].id,first.id)
  const id=await claim(selected,selected.files[1])
  await run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{state:'accepted'}))])
  assert.equal((await status(selected)).status,'processing');assert.equal((await status(first)).status,'pending')
  assert.equal((await run('SELECT file_id FROM order_print_runs WHERE id=$1',[id])).rows[0].file_id,selected.files[1])
  assert.equal((await run("SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND event_type='print_dispatch_selected'",[selected.id])).rows[0].n,1)
})

test('physically finished output with an old monitoring error can be marked done and stays done',async()=>{
  const order=await fixture(),id=await claim(order)
  await run("SELECT observe_order_print($1,'unknown',$2,'Old PowerShell monitoring command failed')",[id,JSON.stringify({requestId:id,printerName:'Fixture printer',state:'unknown'})])
  await run("SELECT complete_print_order_by_staff($1,$2,true,'Checked the physical output')",[order.id,admin])
  const saved=await status(order);assert.equal(saved.status,'completed');assert.ok(saved.completed_at)
  await run("SELECT observe_order_print($1,'unknown',$2,'Still no historical Windows event')",[id,JSON.stringify({requestId:id,printerName:'Fixture printer',state:'unknown'})])
  assert.equal((await status(order)).status,'completed')
  assert.equal((await run('SELECT status FROM queue_entries WHERE order_id=$1',[order.id])).rows[0].status,'served')
})

test('engine-only submission starts processing without inventing printer completion',async()=>{
  const order=await fixture(),id=await claim(order)
  const submitted={requestId:id,printerName:'Fixture printer',state:'submitted',engine:'sumatra',exitCode:0}
  await assert.rejects(run('SELECT submit_order_print($1,$2)',[id,JSON.stringify({...submitted,exitCode:1})]),/successful PDF engine/)
  await run('SELECT submit_order_print($1,$2)',[id,JSON.stringify(submitted)])
  assert.equal((await status(order)).status,'processing');assert.equal((await status(order)).completed_at,null)
  const saved=(await run('SELECT * FROM order_print_runs WHERE id=$1',[id])).rows[0]
  assert.equal(saved.status,'unknown');assert.equal(saved.accepted_at,null)
})

test('starting submission enters Printing before any Windows acceptance or completion',async()=>{
  const order=await fixture(),id=await claim(order)
  await run('SELECT begin_order_print($1,$2,$3)',[id,admin,'JNC-PC'])
  assert.equal((await status(order)).status,'processing');assert.equal((await status(order)).completed_at,null)
  assert.equal((await run('SELECT status FROM queue_entries WHERE order_id=$1',[order.id])).rows[0].status,'serving')
  const record=(await run('SELECT * FROM order_print_runs WHERE id=$1',[id])).rows[0]
  assert.equal(record.accepted_at,null);assert.equal(record.status,'submitting');assert.equal(record.evidence.serverName,'JNC-PC')
  await run('SELECT begin_order_print($1,$2,$3)',[id,admin,'JNC-PC'])
  assert.equal((await run("SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND metadata->>'source'='print_submission_started'",[order.id])).rows[0].n,1)
  await complete(id)
  assert.equal((await status(order)).status,'finishing');assert.equal((await status(order)).completed_at,null)
})

test('a premature completed order can return to the active lane without another print or lost evidence',async()=>{
  const order=await fixture(),id=await claim(order);await complete(id)
  await run('SELECT complete_print_order_by_staff($1,$2,true)',[order.id,admin])
  const completedAt=(await run('SELECT completed_at::text AS value FROM orders WHERE id=$1',[order.id])).rows[0].value
  await assert.rejects(run('SELECT reopen_order_print_for_check($1,$2,false)',[order.id,admin]),/Confirm/)
  await run('SELECT reopen_order_print_for_check($1,$2,true)',[order.id,admin])
  await run('SELECT reconcile_order_print($1)',[order.id])
  assert.equal((await status(order)).status,'finishing');assert.equal((await status(order)).completed_at,null)
  assert.equal((await run('SELECT count(*)::int AS n FROM order_print_runs WHERE order_id=$1',[order.id])).rows[0].n,1)
  assert.equal((await run('SELECT status FROM order_print_runs WHERE id=$1',[id])).rows[0].status,'completed')
  const audit=(await run("SELECT metadata FROM audit_log WHERE entity_id=$1 AND metadata->>'source'='staff_reported_unfinished_output'",[order.id])).rows[0]
  assert.equal(Date.parse(audit.metadata.previousCompletedAt),Date.parse(completedAt))
  await run('SELECT complete_print_order_by_staff($1,$2,true)',[order.id,admin])
  await run("UPDATE orders SET status='collected',collected_at=now() WHERE id=$1",[order.id])
  await assert.rejects(run('SELECT reopen_order_print_for_check($1,$2,true)',[order.id,admin]),/uncollected/)
})

test('staff can complete stuck output explicitly, once, while preserving the original Windows evidence',async()=>{
  const order=await fixture(2,'Stapling'),id=await claim(order)
  await run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{state:'accepted',completionSource:null}))])
  await assert.rejects(run("SELECT complete_print_order_by_staff($1,$2,false,'')",[order.id,admin]),/Confirm that all/)
  await run("SELECT complete_print_order_by_staff($1,$2,true,'Inspected every page and stapled the output')",[order.id,admin])
  await run("SELECT complete_print_order_by_staff($1,$2,true,'Retry')",[order.id,admin])
  assert.equal((await status(order)).status,'completed')
  assert.equal((await run('SELECT status FROM queue_entries WHERE order_id=$1',[order.id])).rows[0].status,'served')
  assert.equal((await run('SELECT status FROM order_print_runs WHERE id=$1',[id])).rows[0].status,'accepted')
  assert.equal((await run('SELECT count(*)::int AS n FROM order_finishing_checks WHERE order_id=$1',[order.id])).rows[0].n,1)
  assert.equal((await run("SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND metadata->>'source'='staff_verified_output'",[order.id])).rows[0].n,1)
})

test('staff completion rejects unsubmitted orders, non-admins and held payments',async()=>{
  const order=await fixture()
  await assert.rejects(run("SELECT complete_print_order_by_staff($1,$2,true,'')",[order.id,admin]),/Send this order/)
  await claim(order)
  await assert.rejects(run("SELECT complete_print_order_by_staff($1,$2,true,'')",[order.id,randomUUID()]),/Administrator/)
  await run("UPDATE orders SET is_paid=false,payment_method='gcash' WHERE id=$1",[order.id])
  await assert.rejects(run("SELECT complete_print_order_by_staff($1,$2,true,'')",[order.id,admin]),/hold/)
})
test('claims reserve capacity without advancing the order; acceptance needs the exact Windows job', async () => {
  const order=await fixture(),id=await claim(order)
  assert.equal((await status(order)).status,'pending')
  await assert.rejects(run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{requestId:randomUUID()}))]),/evidence/)
  assert.equal((await status(order)).status,'pending')
  await run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{state:'accepted'}))])
  const accepted=await status(order); assert.equal(accepted.status,'processing');assert.ok(accepted.confirmed_at);assert.ok(accepted.started_at)
})
test('Windows queues accept parallel jobs and later orders bypass pending print reservations',async()=>{
  const first=await fixture(),second=await fixture(1,'None',false),third=await fixture(1,'None',false),fourth=await fixture(1,'None',false)
  await claim(first,first.files[0],null,'Printer 1',3)
  await claim(second,second.files[0],null,'Printer 2',3)
  await claim(third,third.files[0],null,'Printer 3',3)
  await claim(fourth,fourth.files[0],null,'Printer 4',3)
  assert.equal((await status(first)).status,'pending')
  assert.equal((await status(second)).status,'pending')
  assert.equal((await status(third)).status,'pending')
})

test('old unknown runs from renamed or other-PC printers cannot block a new idle queue',async()=>{
  const first=await fixture(),old=await claim(first,first.files[0],null,'Old PC printer',1)
  await run("SELECT observe_order_print($1,'unknown',$2,'Old queue unavailable')",[old,JSON.stringify({requestId:old,printerName:'Old PC printer',state:'unknown'})])
  const current=await fixture(1,'None',false)
  await claim(current,current.files[0],null,'EPSON3A2BBB (L3250 Series)',1)
  const next=await fixture(1,'None',false)
  await claim(next,next.files[0],null,'EPSON3A2BBB (L3250 Series)',1)
  assert.equal((await run('SELECT status FROM order_print_runs WHERE id=$1',[old])).rows[0].status,'unknown')
  assert.equal((await run('SELECT count(*)::int AS n FROM order_print_runs WHERE order_id IN($1,$2)',[current.id,next.id])).rows[0].n,2)
})

test('printer claims still require nonzero current capacity and an unpaused shop',async()=>{
  const order=await fixture()
  await assert.rejects(claim(order,order.files[0],null,'Installed printer',0),/No ready/)
  await db.exec('UPDATE queue_settings SET active_servers=0')
  try{await assert.rejects(claim(order),/paused/)}finally{await db.exec('UPDATE queue_settings SET active_servers=2')}
})
test('same file cannot be claimed again on a different printer or request ID',async()=>{
  const order=await fixture();await claim(order);await assert.rejects(claim(order),/unique constraint/)
})
test('a lost acceptance response can recover from later Windows evidence without another submission',async()=>{
  const order=await fixture(),id=await claim(order)
  await run("SELECT observe_order_print($1,'unknown',$2,'Response lost')",[id,JSON.stringify({requestId:id,printerName:'Fixture printer',state:'unknown'})])
  assert.equal((await status(order)).status,'pending')
  await run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{state:'printing'}))])
  assert.equal((await status(order)).status,'processing')
  assert.equal((await run('SELECT count(*)::int AS n FROM order_print_runs WHERE order_id=$1',[order.id])).rows[0].n,1)
})
test('unknown or failed printer outcomes do not mark printing complete',async()=>{
  const order=await fixture(),id=await claim(order)
  await run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{state:'accepted'}))])
  await run("SELECT observe_order_print($1,'unknown',$2,'Queue vanished')",[id,JSON.stringify(evidence(id,{state:'unknown',completionSource:null}))])
  assert.equal((await status(order)).status,'processing');assert.equal((await status(order)).completed_at,null)
  await assert.rejects(run("SELECT observe_order_print($1,'completed',$2)",[id,JSON.stringify(evidence(id,{completionSource:null}))]),/Positive/)
})
test('spooler completion stays in the active lane until staff confirm all physical output',async()=>{
  const order=await fixture(2),first=await claim(order);await complete(first)
  assert.equal((await status(order)).status,'processing')
  const second=await claim(order,order.files[1]);await complete(second)
  const waiting=await status(order);assert.equal(waiting.status,'finishing');assert.equal(waiting.completed_at,null)
  assert.equal((await run('SELECT status FROM queue_entries WHERE order_id=$1',[order.id])).rows[0].status,'serving')
  await run('SELECT complete_print_order_by_staff($1,$2,true)',[order.id,admin])
  const saved=await status(order);assert.equal(saved.status,'completed');assert.ok(saved.finishing_at);assert.ok(saved.completed_at)
  assert.equal((await run('SELECT status FROM queue_entries WHERE order_id=$1',[order.id])).rows[0].status,'served')
  assert.ok((await run("SELECT list_order_history('',0,50) AS row")).rows.some(row=>row.row.id===order.id))
})
test('reconciliation recovers an order when its verified completed run was saved before the final transition',async()=>{
  const order=await fixture(),id=await claim(order)
  await run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{state:'accepted',completionSource:null}))])
  await run("UPDATE order_print_runs SET status='completed',evidence=$2,completed_at=now() WHERE id=$1",[id,JSON.stringify(evidence(id))])
  assert.equal((await status(order)).status,'processing')
  await run('SELECT reconcile_order_print($1)',[order.id])
  assert.equal((await status(order)).status,'finishing')
  assert.equal((await status(order)).completed_at,null)
})
test('finishing operations must be verified; staff cannot directly complete a print',async()=>{
  const order=await fixture(1,'Stapling'),id=await claim(order);await complete(id)
  assert.equal((await status(order)).status,'finishing')
  await assert.rejects(run("SELECT transition_queue_order($1,'completed',$2)",[order.id,admin]),/cannot be changed manually/)
  await assert.rejects(run("SELECT verify_order_finishing($1,'Binding',$2)",[order.id,admin]),/not awaiting/)
  await run("SELECT verify_order_finishing($1,'Stapling',$2)",[order.id,admin]);assert.equal((await status(order)).status,'finishing')
  await run('SELECT complete_print_order_by_staff($1,$2,true)',[order.id,admin]);assert.equal((await status(order)).status,'completed')
})
test('verified replacement run can recover a failed run without pretending it succeeded',async()=>{
  const order=await fixture(),id=await claim(order)
  await run('SELECT accept_order_print($1,$2)',[id,JSON.stringify(evidence(id,{state:'accepted'}))])
  await run("SELECT observe_order_print($1,'failed',$2,'Printer error')",[id,JSON.stringify(evidence(id,{state:'failed',completionSource:null}))])
  const replacement=await claim(order,order.files[0],id);await complete(replacement)
  assert.equal((await status(order)).status,'finishing')
  await run('SELECT complete_print_order_by_staff($1,$2,true)',[order.id,admin])
  assert.equal((await status(order)).status,'completed');assert.equal((await run('SELECT status FROM order_print_runs WHERE id=$1',[id])).rows[0].status,'failed')
})
test('history imports are atomic and duplicate IDs do not alter live orders',async()=>{
  const order=await fixture();const original=await status(order)
  const imported={id:randomUUID(),order_number:'ARCHIVE-17',source:'online',status:'completed',created_at:'2026-09-01T01:00:00Z',completed_at:'2026-09-01T01:20:00Z',service_options:{Copies:1},total_price:5,is_paid:true}
  await run("SELECT manage_order_history('import',$1,NULL,$2)",[admin,JSON.stringify([imported])])
  await assert.rejects(run("SELECT manage_order_history('import',$1,NULL,$2)",[admin,JSON.stringify([{...imported,id:randomUUID(),order_number:'ARCHIVE-18'},{...imported,id:order.id,order_number:original.order_number}])]),/already exists/)
  assert.equal((await run("SELECT count(*)::int AS n FROM imported_order_history WHERE order_number='ARCHIVE-18'")).rows[0].n,0)
  assert.equal((await status(order)).status,'pending')
})
test('history corrections preserve production evidence and archival keeps the original order',async()=>{
  const order=await fixture(),id=await claim(order);await complete(id)
  await run('SELECT complete_print_order_by_staff($1,$2,true)',[order.id,admin])
  const before=await status(order)
  await assert.rejects(run("SELECT manage_order_history('edit',$1,$2,$3)",[admin,order.id,JSON.stringify({completed_at:null})]),/immutable/)
  await run("SELECT manage_order_history('edit',$1,$2,$3)",[admin,order.id,JSON.stringify({customer_name:'Corrected name',customer_email:null,customer_phone:null,admin_notes:'Corrected by staff'})])
  await run("SELECT manage_order_history('archive',$1,$2)",[admin,order.id])
  const after=await status(order);assert.deepEqual(after.completed_at,before.completed_at);assert.equal(after.customer_name,'Corrected name');assert.ok(after.history_archived_at)
  assert.ok(!(await run('SELECT list_order_history($1,0,50) AS row',[before.order_number])).rows.some(row=>row.row.id===order.id))
  assert.equal((await run("SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND event_type IN('history_edit','history_archive')",[order.id])).rows[0].n,2)
})
test('public roles cannot claim, approve, complete, import or enumerate print history',async()=>{
  for(const signature of ['claim_order_print(uuid,uuid,uuid,text,text,uuid,text,integer,uuid,integer)','begin_order_print(uuid,uuid,text)','reopen_order_print_for_check(uuid,uuid,boolean)','accept_order_print(uuid,jsonb)','observe_order_print(uuid,text,jsonb,text)','submit_order_print(uuid,jsonb)','complete_print_order_by_staff(uuid,uuid,boolean,text)','manage_order_history(text,uuid,uuid,jsonb)','list_order_history(text,integer,integer)']) {
    assert.equal((await run("SELECT has_function_privilege('anon',$1,'EXECUTE') AS allowed",[signature])).rows[0].allowed,false)
    assert.equal((await run("SELECT has_function_privilege('authenticated',$1,'EXECUTE') AS allowed",[signature])).rows[0].allowed,false)
  }
})

test('saved queue algorithms drive actual dispatch, while default uses the original ATC-P formula',async()=>{
  const first=await fixture(),second=randomUUID()
  await run("UPDATE orders SET created_at=now()-interval '20 minutes',estimated_duration_minutes=12 WHERE id=$1",[first.id])
  await run("INSERT INTO orders(id,service_id,source,service_options,estimated_duration_minutes,is_paid,created_at) VALUES($1,$2,'kiosk','{\"Transaction Type\":\"walk-in\"}',3,true,now()-interval '10 minutes')",[second,service])
  for(const [method,expected] of [['fifo',first.id],['lifo',second],['spt',second],['lpt',first.id],['id',first.id],['edd',first.id],['ldd',first.id]]) {
    await run("SELECT save_queue_algorithm('walk-in',$1,$2)",[method,admin]);assert.equal((await run('SELECT next_sop_order() AS id')).rows[0].id,expected,method)
  }
  await assert.rejects(run("SELECT save_queue_algorithm('walk-in','cpm',$1)",[admin]),/CPM requires/)
  const tasks=JSON.stringify([{id:'prepare',minutes:2,dependsOn:[]},{id:'print',minutes:8,dependsOn:['prepare']},{id:'bind',minutes:3,dependsOn:['print']}])
  await run("UPDATE orders SET service_options=jsonb_set(service_options,'{Workflow tasks}',to_jsonb($1::text)) WHERE id IN($2,$3)",[tasks,first.id,second])
  await run("SELECT save_queue_algorithm('walk-in','cpm',$1)",[admin]);assert.equal((await run('SELECT workflow_critical_minutes($1) AS n',[JSON.stringify(tasks)])).rows[0].n,'13')
  await run("SELECT save_queue_algorithm('walk-in','dispatch',$1)",[admin]);assert.equal((await run('SELECT next_sop_order() AS actual,next_sop_order_atcp() AS original')).rows[0].actual,(await run('SELECT next_sop_order_atcp() AS id')).rows[0].id)
})
