import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import ts from 'typescript'
const url=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
const state={admin:true,rpcCalls:0,rpcError:null,row:{status:'completed',completed_at:'2026-10-29T02:00:00Z'},readError:null,readyEmails:[],emailFailure:false}
globalThis.__completionAction=state
const code=ts.transpileModule(await fs.readFile('src/lib/actions/print-workflow.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
  .replace("'@/lib/admin/require-admin'",JSON.stringify(url("export const requireAdmin=async()=>globalThis.__completionAction.admin?{ok:true,userId:'test-admin'}:{ok:false,error:'Unauthorized'}")))
  .replace("'@/lib/utils/uuid'",JSON.stringify(url('export const isUuid=value=>typeof value===\'string\'&&/^[a-f0-9-]{36}$/.test(value)')))
  .replace("'@/lib/server/ticket-email'",JSON.stringify(url("export const queueOrderReady=async(id)=>{const s=globalThis.__completionAction;s.readyEmails.push(id);if(s.emailFailure)throw Error('Email unavailable')}")))
  .replace("'@/lib/supabase/admin'",JSON.stringify(url("export const supabaseAdmin={async rpc(){const s=globalThis.__completionAction;s.rpcCalls++;return {error:s.rpcError}},from(){const q={select(){return q},eq(){return q},async maybeSingle(){return {data:globalThis.__completionAction.row,error:globalThis.__completionAction.readError}}};return q}}")))
const {completePrintedOrderAction}=await import(url(code)),id='00000000-0000-4000-8000-000000000001'
test('completion action returns the saved completed state and timestamp',async()=>{
  assert.deepEqual(await completePrintedOrderAction(id,true),{ok:true,status:'completed',completedAt:'2026-10-29T02:00:00Z'})
  assert.deepEqual(state.readyEmails,[id])
})
test('an RPC success without persisted completion is never reported as done',async()=>{
  const before=state.readyEmails.length
  state.row={status:'processing',completed_at:null}
  assert.equal((await completePrintedOrderAction(id,true)).ok,false)
  state.row=null;assert.equal((await completePrintedOrderAction(id,true)).ok,false)
  state.row={status:'completed',completed_at:'2026-10-29T02:00:00Z'}
  assert.equal(state.readyEmails.length,before)
})
test('unauthorized or unconfirmed completion cannot call the completion RPC',async()=>{
  const before=state.rpcCalls;state.admin=false
  assert.equal((await completePrintedOrderAction(id,true)).ok,false)
  state.admin=true;assert.equal((await completePrintedOrderAction(id,false)).ok,false)
  assert.equal(state.rpcCalls,before)
})
test('database errors remain visible and already collected orders remain collected',async()=>{
  const before=state.readyEmails.length
  state.readError={message:'Read unavailable'};assert.equal((await completePrintedOrderAction(id,true)).ok,false);state.readError=null
  state.row={status:'collected',completed_at:'2026-10-29T02:00:00Z'}
  assert.equal((await completePrintedOrderAction(id,true)).status,'collected')
  assert.equal(state.readyEmails.length,before)
})

test('an email service outage never rolls back staff-confirmed completion',async()=>{
  state.row={status:'completed',completed_at:'2026-10-29T02:00:00Z'};state.emailFailure=true
  assert.equal((await completePrintedOrderAction(id,true)).ok,true)
  state.emailFailure=false
})
