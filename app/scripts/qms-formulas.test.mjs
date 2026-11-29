import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { typescriptLoader } from './lib/load-typescript.mjs'

const url = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const fixtures = { policy: { intakeState:'online', enforceHours:true, openingMinute:420, closingMinute:1140, workingDays:[1] }, traffic:'peak', receipts:[] }
globalThis.__formulaFixtures = fixtures
const load = typescriptLoader(new Map([
  [path.resolve('src/lib/sop/settings-server.ts'),url('export const loadSopSettings=async()=>({configured:true, policy:globalThis.__formulaFixtures.policy})')],
  [path.resolve('src/lib/queue/walk-in-arrivals.ts'),url('export const loadHourlyTraffic=async()=>({classification:globalThis.__formulaFixtures.traffic})')],
  [path.resolve('src/lib/supabase/admin.ts'),url(`
    export const supabaseAdmin={ from(table){
      const q={select:()=>q,eq:()=>q,gte:()=>q,lt:()=>q,order:()=>q,
        maybeSingle:async()=>({data:{value:{amount:20.45}},error:null}),
        limit:async()=>({data:globalThis.__formulaFixtures.receipts,error:null})}
      return q
    }}
  `)],
]))
const { scheduledProductionGate } = await load('src/lib/queue/scheduled-production.ts')
const { loadDailySales } = await load('src/lib/admin/daily-sales.ts')
const { businessDateBounds, emptyBusinessTotals, addBusinessOrder } = await load('src/lib/admin/business-totals.ts')

test('scheduled production waits during peak hours and starts in the final hour of the saved workday',async()=>{
  const date = time => new Date('2026-11-30T'+time+':00+08:00')
  assert.match(await scheduledProductionGate(date('17:59')),/non-peak/)
  assert.equal(await scheduledProductionGate(date('18:00')),null)
  assert.match(await scheduledProductionGate(date('19:00')),/outside/)
  fixtures.traffic='non-peak'
  assert.equal(await scheduledProductionGate(date('10:00')),null)
  fixtures.policy.closingMinute=1200
  fixtures.traffic='peak'
  assert.match(await scheduledProductionGate(date('18:00')),/non-peak/)
  assert.equal(await scheduledProductionGate(date('19:00')),null)
})

test('daily reconciliation counts each QMS receipt once and adds a separate manual total',async()=>{
  fixtures.receipts = [
    {entity_id:'cash-order',metadata:{amount:10.1,method:'cash'}},
    {entity_id:'cash-order',metadata:{amount:10.1,method:'cash'}},
    {entity_id:'wallet-one',metadata:{amount:12.2,method:'gcash'}},
    {entity_id:'wallet-two',metadata:{amount:30.25,method:'paymaya'}},
  ]
  const bounds = businessDateBounds('2026-11-29')
  assert.deepEqual(bounds,{start:'2026-11-28T16:00:00.000Z',end:'2026-11-29T16:00:00.000Z'})
  assert.equal(businessDateBounds('2026-02-31'),null)
  assert.deepEqual(await loadDailySales('2026-11-29',bounds),{
    qmsSales:52.55,offlineSales:20.45,reconciledSales:73,cash:10.1,gcash:12.2,maya:30.25,other:0,
  })
})

test('unpaid balance counts only active cash walk-ins and leaves paid and held orders out',()=>{
  const totals = emptyBusinessTotals()
  const cash = {status:'pending',service_options:{},is_paid:false,total_price:10.25,payment_method:'cash'}
  for (const order of [
    cash, {...cash,status:'completed'}, {...cash,is_paid:true}, {...cash,status:'collected'},
    {...cash,payment_method:'gcash'}, {...cash,service_options:{'Transaction Type':'schedule'}},
    {...cash,status:'completed',disposal_recorded_at:'2026-11-29'},
  ]) addBusinessOrder(totals,order)
  assert.deepEqual(totals,{walkIn:6,scheduled:1,unpaidCents:2050})
})
