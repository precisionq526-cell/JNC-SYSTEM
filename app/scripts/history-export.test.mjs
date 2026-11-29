import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {typescriptLoader} from './lib/load-typescript.mjs'
const url=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
const row={id:'00000000-0000-4000-8000-000000000001',order_number:'ORD-20261108-001',source:'online',status:'collected',created_at:'2026-11-08T01:00:00Z',confirmed_at:null,started_at:null,finishing_at:null,completed_at:'2026-11-08T01:10:00Z',collected_at:'2026-11-08T01:15:00Z',customer_name:'PRIVATE NAME',customer_email:'private@example.test',customer_phone:'PRIVATE PHONE',admin_notes:'PRIVATE NOTES',service_options:{'Paper Size':'A4','Print Color':'B&W',Copies:2,'Total pages':4,'Page layout':'PRIVATE FILENAME','Customer notes':'PRIVATE ADDRESS'},pricing_quote:{pages:[{fileName:'PRIVATE FILE'}]},total_price:24,is_paid:true,payment_method:'cash'}
globalThis.__historyExportRows=[row]
const load=typescriptLoader(new Map([
  [path.resolve('src/lib/admin/require-admin.ts'),url('export const requireAdmin=async()=>({ok:true,userId:"test-admin"})')],
  [path.resolve('src/lib/supabase/admin.ts'),url('export const supabaseAdmin={async rpc(_name,args){return {data:globalThis.__historyExportRows.slice(args.p_offset,args.p_offset+args.p_limit),error:null}}}')],
]))
const {exportHistoryRecord,historyCsvRows,closedHistoryRecord}=await load('src/lib/admin/history-export.ts')
const {exportOrderHistoryAction}=await load('src/lib/actions/order-history.ts')

test('server export and CSV contain only approved transaction fields and one public Order ID',async()=>{
  const result=await exportOrderHistoryAction()
  assert.equal(result.ok,true)
  const text=JSON.stringify(result.records)
  assert.doesNotMatch(text,/PRIVATE|private@example|00000000-0000|customer_|admin_notes|service_options|pricing_quote/)
  const csv=historyCsvRows(result.records)
  assert.equal(csv[0][0],'Order ID');assert.equal(csv[1][0],row.order_number)
  assert.equal(csv[0].filter(value=>value==='Order ID').length,1)
  for(const forbidden of ['Order number','Email','Phone','Notes','Configuration JSON'])assert.ok(!csv[0].includes(forbidden))
  assert.equal(result.records[0].pages,4);assert.equal(result.records[0].copies,2)
})

test('unexpected nested print options cannot be copied into export values',()=>{
  const result=exportHistoryRecord({...row,service_options:{'Paper Size':'PRIVATE NAME','Print Color':{toString:'PRIVATE'},Copies:{toString:'PRIVATE'},'Back to back':{toString:'PRIVATE'}}})
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/)
  assert.equal(result.paper,null);assert.equal(result.color,null);assert.equal(result.copies,null)
})

test('ready orders stay out of exported history; imported records and worksheets retain their public references',async()=>{
  assert.equal(closedHistoryRecord({...row,status:'completed'}),false)
  assert.equal(closedHistoryRecord({...row,status:'completed',history_origin:'imported'}),true)
  globalThis.__historyExportRows=[{...row,status:'completed'},row]
  const result=await exportOrderHistoryAction()
  assert.equal(result.records.length,1)
  const sample=exportHistoryRecord({...row,worksheet:true})
  assert.equal(sample.paid,null);assert.equal(sample.order_id,row.order_number)
})
