import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { typescriptLoader } from './lib/load-typescript.mjs'

const db = new PGlite(), originalEnv = { ...process.env }
after(async () => { await db.close(); for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key]; Object.assign(process.env, originalEnv) })
await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL AS $$ SELECT NULL::uuid $$; CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint); CREATE TABLE storage.objects(bucket_id text,name text,created_at timestamptz DEFAULT now());")
const base = await fs.readFile('supabase/migrations/20260513_initial_schema.sql', 'utf8')
await db.exec(base.slice(0, base.indexOf('-- REALTIME CONFIG')))
await db.exec((await fs.readFile('supabase/migrations/20260529_mg1_hardware_failover.sql', 'utf8')).replace(/^ALTER PUBLICATION.*$/gm, ''))
for (const file of ['20261012_live_data_integrity.sql','20261025_sop_operations.sql','20261027_verified_print_workflow.sql','20261027170000_multi_printer_dispatch.sql','20261028090000_staff_print_completion.sql','20261029090000_printer_queue_readiness.sql','20261029110000_staff_selected_print_dispatch.sql','20261029130000_printing_lane_output_confirmation.sql']) await db.exec(await fs.readFile('supabase/migrations/' + file, 'utf8'))
const migration = await fs.readFile('supabase/migrations/20261103090000_cloud_ordering.sql', 'utf8')
const alignment = await fs.readFile('supabase/migrations/20261108090000_order_lifecycle_alignment.sql', 'utf8')
const qmsFormulas = await fs.readFile('supabase/migrations/20261129090000_qms_formulas.sql', 'utf8')
await db.exec(migration)
const service = (await db.query("SELECT id FROM services WHERE slug='printing'")).rows[0].id
async function order(patch = {}) {
  const data = { id: randomUUID(), method: 'cash', paid: false, source: 'online', transaction: 'walk-in', ...patch }
  await db.query("INSERT INTO orders(id,service_id,source,service_options,total_price,estimated_duration_minutes,is_paid,payment_method,ticket_released_at,customer_email) VALUES($1,$2,$3,$4,3,5,$5,$6,now(),'synthetic@example.test')",
    [data.id, service, data.source, JSON.stringify({ 'Transaction Type': data.transaction }), data.paid, data.method])
  return data.id
}
const jobs = async id => (await db.query('SELECT * FROM cloud_ticket_emails WHERE order_id=$1 ORDER BY kind', [id])).rows
const activate = () => db.exec("UPDATE cloud_order_settings SET value='true' WHERE key='cloud-ordering-enabled'")

const sent = [], orders = new Map()
globalThis.__cloudEmailDb = {
  async rpc(_name, args) { return { data: (await db.query('SELECT * FROM claim_cloud_ticket_emails($1,$2)', [args.p_order_id, args.p_limit])).rows, error: null } },
  from(table) { let values, filters = []; const query = {
    select() { return query }, update(value) { values = value; return query }, eq(key,value) { filters.push([key,value]); return query },
    async maybeSingle() { const id = filters.find(([key]) => key === 'id')?.[1]; return { data: orders.get(id) ?? null, error: null } },
    async then(resolve,reject) {
      try {
        assert.equal(table,'cloud_ticket_emails')
        const entries=Object.entries(values), params=entries.map(([,value])=>value), where=filters.map(([key,value])=>{params.push(value);return key+'=$'+params.length})
        await db.query('UPDATE cloud_ticket_emails SET '+entries.map(([key],i)=>key+'=$'+(i+1)).join(',')+' WHERE '+where.join(' AND '),params)
        resolve({error:null})
      } catch(error) {reject(error)}
    },
  }; return query },
}
globalThis.__cloudSmtp = { async sendMail(message) { sent.push(message); return { accepted: ['synthetic@example.test'] } }, close() {} }
const dataUrl = code => 'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
const load = typescriptLoader(new Map([
  [path.resolve('src/lib/supabase/admin.ts'),dataUrl('export const supabaseAdmin=globalThis.__cloudEmailDb')],
  [path.resolve('src/lib/sop/pickup-token.ts'),dataUrl('export const pickupToken=id=>id+".synthetic-signature"')],
]))
// Override just SMTP, while exercising the real shared worker and SQL job claims.
const ts = await import('typescript')
let workerCode = ts.transpileModule(await fs.readFile('src/lib/server/cloud-ticket-email.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/import ['"]server-only['"];?/g,'')
const email = await load('src/lib/kiosk/ticket-email.ts')
globalThis.__cloudEmailRules=email
workerCode=workerCode.replace("'nodemailer'",JSON.stringify(dataUrl('export default {createTransport:()=>globalThis.__cloudSmtp}')))
  .replace("'qrcode'",JSON.stringify(dataUrl('export default {toBuffer:async()=>new Uint8Array([1,2,3])}')))
  .replace("'@/lib/supabase/admin'",JSON.stringify(dataUrl('export const supabaseAdmin=globalThis.__cloudEmailDb')))
  .replace("'@/lib/sop/pickup-token'",JSON.stringify(dataUrl('export const pickupToken=id=>id+".synthetic-signature"')))
  .replace("'@/lib/kiosk/ticket-email'",JSON.stringify(dataUrl('export const {canEmailTicket,canEmailReady,canEmailReceived,DEFAULT_TICKET_SENDER,ticketEmailContent,readyEmailContent,receivedEmailContent}=globalThis.__cloudEmailRules')))
const worker=await import(dataUrl(workerCode))
test('migration is repeatable, keeps existing pricing, and leaves shared email activation explicit', async () => {
  const rates = (await db.query('SELECT pricing FROM sop_settings WHERE id=1')).rows[0].pricing
  await db.exec(migration)
  assert.deepEqual((await db.query('SELECT pricing FROM sop_settings WHERE id=1')).rows[0].pricing, rates)
  assert.equal((await db.query("SELECT value FROM cloud_order_settings WHERE key='cloud-ordering-enabled'")).rows[0].value, false)
  const id = await order(); assert.equal((await jobs(id)).length, 0)
  await activate()
  await db.query("UPDATE orders SET admin_notes='Unrelated edit' WHERE id=$1", [id])
  assert.equal((await jobs(id)).length, 0)
})
test('cash pickup releases once; wallet and scheduled counter tickets wait for payment approval', async () => {
  for (const [method, transaction, held] of [['cash','walk-in',false],['gcash','walk-in',true],['cash','schedule',true]]) {
    const id = await order({ method, transaction })
    assert.equal((await jobs(id)).length, held ? 0 : 1)
    if (held) await db.query('UPDATE orders SET is_paid=true WHERE id=$1', [id])
    assert.equal((await jobs(id)).length, 1)
    await db.query('UPDATE orders SET is_paid=true WHERE id=$1', [id])
    assert.equal((await jobs(id)).length, 1)
  }
})
test('claiming from two workers cannot resend a claimed or completed email', async () => {
  const id = await order()
  const first = (await db.query('SELECT * FROM claim_cloud_ticket_emails($1,2)', [id])).rows
  const second = (await db.query('SELECT * FROM claim_cloud_ticket_emails($1,2)', [id])).rows
  assert.equal(first.length, 1); assert.equal(second.length, 0); assert.ok(first[0].lease_id)
  await db.query("UPDATE cloud_ticket_emails SET status='sent' WHERE order_id=$1", [id])
  assert.equal((await db.query('SELECT * FROM claim_cloud_ticket_emails($1,2)', [id])).rows.length, 0)
})
test('interrupted sends require review, and only completed orders enqueue ready emails', async () => {
  const id = await order()
  await db.query('SELECT * FROM claim_cloud_ticket_emails($1,2)', [id])
  await db.query("UPDATE cloud_ticket_emails SET updated_at=now()-interval '6 minutes' WHERE order_id=$1", [id])
  await db.query('SELECT * FROM claim_cloud_ticket_emails($1,2)', [id])
  assert.equal((await jobs(id))[0].status, 'review')
  await db.query("UPDATE orders SET status='processing' WHERE id=$1", [id])
  assert.equal((await jobs(id)).length, 1)
  await db.query("UPDATE orders SET status='completed',completed_at=now() WHERE id=$1", [id])
  assert.deepEqual((await jobs(id)).map(row => row.kind), ['ready','ticket'])
})
test('anonymous clients cannot read shared quotes, payment settings, private jobs or claim mail', async () => {
  await db.exec('SET ROLE anon')
  try {
    for (const table of ['cloud_order_quotes','cloud_order_settings','cloud_ticket_emails','cloud_upload_usage']) await assert.rejects(db.query('SELECT * FROM ' + table), /permission denied/)
    await assert.rejects(db.query('SELECT * FROM claim_cloud_ticket_emails(NULL,10)'), /permission denied/)
  } finally { await db.exec('RESET ROLE') }
})
test('upload quota failures roll back their counters and cannot exceed the 200 MB file limit', async () => {
  const session = randomUUID(), ip = 'a'.repeat(64)
  await db.query('SELECT reserve_cloud_upload($1,$2,$3)', [session, ip, 10])
  await assert.rejects(db.query('SELECT reserve_cloud_upload($1,$2,$3)', [session, ip, 209715201]), /Invalid upload/)
  await db.query("UPDATE cloud_upload_usage SET files=200 WHERE scope=$1", ['ip:' + ip])
  await assert.rejects(db.query('SELECT reserve_cloud_upload($1,$2,$3)', [session, ip, 10]), /Daily upload limit/)
  const usage = (await db.query('SELECT files FROM cloud_upload_usage WHERE scope=$1', ['ip:' + ip])).rows[0]
  assert.equal(usage.files, 200)
})

test('real shared email worker rechecks payment, sends once, and records ambiguous SMTP as review', async () => {
  process.env.SMTP_PASS='synthetic-password'
  const id=await order(), record=(await db.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0]
  orders.set(id,record)
  await worker.runCloudTicketEmails(id);await worker.runCloudTicketEmails(id)
  assert.equal(sent.filter(message=>message.messageId.includes(id)).length,1)
  assert.equal((await jobs(id))[0].status,'sent')
  const uncertain=await order();orders.set(uncertain,(await db.query('SELECT * FROM orders WHERE id=$1',[uncertain])).rows[0])
  globalThis.__cloudSmtp.sendMail=async()=>{throw Error('Connection closed after DATA')}
  await worker.runCloudTicketEmails(uncertain);await worker.runCloudTicketEmails(uncertain)
  assert.equal((await jobs(uncertain))[0].status,'review')
  const held=await order();orders.set(held,{...(await db.query('SELECT * FROM orders WHERE id=$1',[held])).rows[0],payment_method:'gcash',is_paid:false})
  await worker.runCloudTicketEmails(held)
  assert.equal((await jobs(held))[0].status,'cancelled')
})

test('alignment migration is repeatable and receipts enqueue before payment approval without mailing old edits',async()=>{
  await db.exec(alignment);await db.exec(alignment)
  const old=await order()
  await db.query("UPDATE orders SET created_at='2020-01-01',admin_notes='Old record' WHERE id=$1",[old])
  assert.equal((await jobs(old)).find(job=>job.kind==='received').status,'cancelled')
  for(const [method,transaction,source] of [['gcash','walk-in','online'],['cash','schedule','online'],['cash','walk-in','kiosk']]){
    const id=await order({method,transaction,source})
    assert.equal((await jobs(id)).find(job=>job.kind==='received').status,'queued')
    assert.equal((await jobs(id)).some(job=>job.kind==='ticket'),false)
    await db.query("UPDATE orders SET admin_notes='Unrelated edit' WHERE id=$1",[id])
    assert.equal((await jobs(id)).filter(job=>job.kind==='received').length,1)
  }
})

test('the shared receipt worker sends pending orders once with no pickup QR or reserved order number',async()=>{
  globalThis.__cloudSmtp.sendMail=async message=>{sent.push(message);return {accepted:['synthetic@example.test']}}
  const id=await order({method:'gcash'}),record=(await db.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0]
  orders.set(id,record)
  await worker.runCloudTicketEmails(id);await worker.runCloudTicketEmails(id)
  const messages=sent.filter(message=>message.messageId==='<jnc-received-'+id+'@jnc.local>')
  assert.equal(messages.length,1);assert.match(messages[0].subject,/Order received/)
  assert.equal(messages[0].attachments.length,0);assert.ok(!messages[0].text.includes(record.order_number))
  assert.match(messages[0].text,/awaiting staff verification/)
})

test('shared pickup email is sent once after staff completion while the order awaits pickup',async()=>{
  const id = await order()
  async function readOrder() {
    orders.set(id,(await db.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0])
  }
  const pickupEmails = () => sent.filter(message=>message.messageId === '<jnc-ready-'+id+'@jnc.local>')
  await readOrder()
  await worker.runCloudTicketEmails(id)
  assert.equal(pickupEmails().length,0)
  await db.query("UPDATE orders SET status='completed',completed_at=now() WHERE id=$1",[id])
  await readOrder()
  await worker.runCloudTicketEmails(id)
  await worker.runCloudTicketEmails(id)
  assert.equal(pickupEmails().length,1)
  assert.match(pickupEmails()[0].text,/ready for pickup/)
  assert.equal((await jobs(id)).find(job=>job.kind==='ready').status,'sent')
})

test('history starts after pickup while ready orders remain active',async()=>{
  const id=await order({paid:true})
  await db.query("UPDATE orders SET status='completed',completed_at=now() WHERE id=$1",[id])
  assert.equal((await db.query('SELECT * FROM list_order_history($1,0,50)',[id])).rows.length,0)
  await db.query("UPDATE orders SET status='collected',collected_at=now() WHERE id=$1",[id])
  assert.equal((await db.query('SELECT * FROM list_order_history($1,0,50)',[id])).rows.length,1)
})

test('QMS migration is repeatable and public submission enforces selected pages and the Manila pickup date',async()=>{
  await db.exec(qmsFormulas)
  await db.exec(qmsFormulas)
  await db.exec("UPDATE sop_settings SET policy=jsonb_set(policy,'{enforceHours}','false'); UPDATE orders SET status='cancelled' WHERE status IN ('pending','queued')")
  await db.query("INSERT INTO service_options(service_id,name,option_type,default_value,choices,is_required) VALUES($1,'Copies','number','1',NULL,true),($1,'Paper Size','select','A4','[\"A4\"]',true) ON CONFLICT DO NOTHING",[service])
  const submit = async (count, copies, transaction = 'walk-in', pickup = null) => {
    const id = randomUUID(), rate = 3
    const quote = {version:1, paper:'A4', copies, student:false, total:count*copies*rate, expiresAt:new Date(Date.now()+3600000).toISOString(),
      pages:Array.from({length:count},(_,i)=>({fileIndex:0,page:i+1,category:'bw',textCoverage:0,imageCoverage:0})),finishing:[]}
    const meta = {serviceId:service,source:'online',serviceOptions:{Copies:copies,'Paper Size':'A4','Transaction Type':transaction,...(pickup?{'Pickup At':pickup}:{})},pricingQuote:quote}
    const files = [{file_name:'fixture.pdf',file_type:'application/pdf',file_size:10,storage_bucket:'order-files',storage_path:id+'/fixture.pdf',metadata:{pageCount:count}}]
    return (await db.query('SELECT commit_order_submission($1,$1,$2,$3) AS receipt',[id,JSON.stringify(meta),JSON.stringify(files)])).rows[0].receipt
  }
  await assert.rejects(submit(31,1),/30 selected pages/)
  const today = (await db.query("SELECT (now() AT TIME ZONE 'Asia/Manila')::date::text AS date")).rows[0].date
  await assert.rejects(submit(1,1,'schedule',today+'T19:00:00+08:00'),/starting tomorrow/)
  const first = await submit(30,2)
  await submit(2,1)
  assert.equal(first.totalPrice,180)
  assert.equal((await db.query('SELECT next_sop_order() AS first')).rows[0].first,first.orderId)
  const admin = randomUUID()
  await db.query('INSERT INTO auth.users(id) VALUES($1)',[admin])
  await db.query("INSERT INTO profiles(id,role) VALUES($1,'admin')",[admin])
  await assert.rejects(db.query("SELECT save_queue_algorithm('walk-in','lifo',$1)",[admin]),/always use FIFO/)
  await db.query("SELECT save_queue_algorithm('schedule','cpm',$1)",[admin])
  await db.exec("UPDATE orders SET status='cancelled' WHERE status IN ('pending','queued')")
  const short = await order({transaction:'schedule',paid:true}), long = await order({transaction:'schedule',paid:true})
  await db.query("UPDATE orders SET estimated_duration_minutes=2,service_options=service_options||jsonb_build_object('Pickup At',now()+interval '1 day 10 minutes') WHERE id=$1",[short])
  await db.query("UPDATE orders SET estimated_duration_minutes=10,service_options=service_options||jsonb_build_object('Pickup At',now()+interval '1 day 15 minutes') WHERE id=$1",[long])
  assert.equal((await db.query('SELECT next_sop_order() AS first')).rows[0].first,long)
})
