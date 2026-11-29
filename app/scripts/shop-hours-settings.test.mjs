import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { typescriptLoader } from './lib/load-typescript.mjs'

const url=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
const state={admin:true,online:true,configured:true,failSave:false,writes:[],cache:new Map(),row:null}
globalThis.__shopHoursSettings=state
const overrides=new Map([
  [path.resolve('src/lib/admin/require-admin.ts'),url(`export const requireAdmin=async()=>globalThis.__shopHoursSettings.admin?{ok:true,userId:'hours-admin'}:{ok:false,error:'Unauthorized'}`)],
  [path.resolve('src/lib/sop/local-store.ts'),url(`export const cacheValue=(key,value)=>globalThis.__shopHoursSettings.cache.set(key,value);export const cachedValue=key=>{const value=globalThis.__shopHoursSettings.cache.get(key);return value?{value}:null}`)],
  [path.resolve('src/lib/server/ticket-email.ts'),url('export const queueOrderTicket=async()=>{}')],
  [path.resolve('src/lib/sop/pickup-token.ts'),url('export const readPickupToken=()=>null')],
  [path.resolve('src/lib/supabase/admin.ts'),url(`export const supabaseAdmin={from(table){let patch;const query={select(){return query},eq(){return query},abortSignal(){return query},update(value){patch=value;return query},async single(){const s=globalThis.__shopHoursSettings;if(!s.online)return {data:null,error:{code:'NETWORK'}};if(!s.configured)return {data:null,error:{code:'PGRST116'}};if(patch){if(s.failSave)return {data:null,error:{code:'NETWORK'}};s.writes.push(patch);Object.assign(s.row,patch)}return {data:structuredClone(s.row),error:null}}};return query}}`)],
])
const load=typescriptLoader(overrides)
const {DEFAULT_SHOP_POLICY,intakeAvailability}=await load('src/lib/sop/policy.ts')
const {SOP_PRICING}=await load('src/lib/sop/pricing.ts')
const {loadSopSettings}=await load('src/lib/sop/settings-server.ts')
const {saveSopSettingsAction}=await load('src/lib/actions/sop-operations.ts')
const {validatePickupAt}=await load('src/lib/kiosk/pickup.ts')
const hours={openingMinute:570,closingMinute:1140,workingDays:[6,2,4]}
function fixture(){Object.assign(state,{admin:true,online:true,configured:true,failSave:false,row:{policy:structuredClone(DEFAULT_SHOP_POLICY),pricing:structuredClone(SOP_PRICING)}});state.writes.length=0;state.cache.clear()}

test('saved shop hours persist, preserve policy/pricing and update intake plus pickup validation',async()=>{
  fixture()
  const pricing=structuredClone(state.row.pricing)
  const result=await saveSopSettingsAction(hours)
  assert.equal(result.ok,true,result.error);assert.equal(state.writes[0].updated_by,'hours-admin')
  assert.deepEqual(state.row.pricing,pricing)
  assert.equal(state.row.policy.dispatchMode,DEFAULT_SHOP_POLICY.dispatchMode)
  assert.deepEqual(state.row.policy.workingDays,[2,4,6])
  const reloaded=await loadSopSettings()
  assert.equal(reloaded.policy.openingMinute,570);assert.equal(reloaded.policy.closingMinute,1140)
  assert.equal(intakeAvailability(reloaded.policy,new Date('2026-11-10T09:00:00+08:00')).accepting,false)
  assert.equal(intakeAvailability(reloaded.policy,new Date('2026-11-10T18:30:00+08:00')).accepting,true)
  assert.equal(intakeAvailability(reloaded.policy,new Date('2026-11-11T12:00:00+08:00')).accepting,false)
  const now=Date.parse('2026-11-09T00:00:00+08:00')
  assert.equal(validatePickupAt('2026-11-10T18:30:00+08:00',now,reloaded.policy),null)
  assert.match(validatePickupAt('2026-11-10T19:01:00+08:00',now,reloaded.policy),/configured hours/)
  assert.match(validatePickupAt('2026-11-11T12:00:00+08:00',now,reloaded.policy),/working day/)
})

test('anonymous callers and invalid schedules cannot change policy',async()=>{
  fixture();state.admin=false
  assert.equal((await saveSopSettingsAction(hours)).ok,false)
  state.admin=true
  for(const patch of [null,{}, {...hours,openingMinute:1140}, {...hours,openingMinute:-1}, {...hours,closingMinute:1440}, {...hours,openingMinute:570.5}, {...hours,workingDays:[]}, {...hours,workingDays:[1,1]}, {...hours,workingDays:[7]}, {...hours,pricing:{rates:{}}}])assert.equal((await saveSopSettingsAction(patch)).ok,false,JSON.stringify(patch))
  assert.equal(state.writes.length,0)
})

test('missing setup, offline mirrors and failed writes never report a saved schedule',async()=>{
  fixture();state.configured=false
  assert.equal((await saveSopSettingsAction(hours)).ok,false)
  state.configured=true;await loadSopSettings();state.online=false
  assert.equal((await saveSopSettingsAction(hours)).ok,false)
  state.online=true;state.failSave=true
  assert.equal((await saveSopSettingsAction(hours)).ok,false)
  assert.equal(state.writes.length,0)
  assert.deepEqual(state.cache.get('sop-settings').policy,DEFAULT_SHOP_POLICY)
})
