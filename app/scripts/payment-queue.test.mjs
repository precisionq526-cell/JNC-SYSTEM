import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
import {encodePaymentNotes} from '../src/lib/kiosk/payment.ts'
const url=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
const base={created_at:new Date(Date.now()-300000).toISOString(),estimated_duration_minutes:5,service_options:{Copies:1},status:'pending',started_at:null,is_rush:false,services:{name:'Printing'},queue_entries:[],order_files:[]}
const cash={...base,id:'cash',is_paid:false,customer_notes:encodePaymentNotes({method:'cash',status:'unpaid'})}
const wallet={...base,id:'wallet',is_paid:false,payment_method:null,customer_notes:encodePaymentNotes({method:'gcash',status:'pending-verification'})}
const extraRows=[],completedRows=[],laneFilters=[]
const arrivals=[new Date(Date.now()-30*60000).toISOString(),new Date(Date.now()-15*60000).toISOString()]
globalThis.__paymentQueueDb={from(table){let fields='',scope=null,exclude=false,maximum=Infinity;const query={select(value){fields=value;return query},eq(){return query},in(){return query},gte(){return query},or(){return query},order(){return query},contains(column,value){scope=value['Transaction Type'];laneFilters.push('contains');return query},not(column,operator,value){scope=JSON.parse(value)['Transaction Type'];exclude=true;laneFilters.push('not');return query},limit(value){maximum=value;return query},async single(){return {data:{active_servers:1,atc_lookahead:2,page_penalty:0,max_wait_minutes:60},error:null}},then(resolve,reject){let data=table==='services'?[{estimated_duration_minutes:5}]:fields.startsWith('id, order_number')?completedRows:[cash,wallet,...extraRows];if(scope)data=data.filter(row=>(row.service_options?.['Transaction Type']===scope)!==exclude);data=data.slice(0,maximum);return Promise.resolve({data,error:null,count:data.length}).then(resolve,reject)}};return query}}
const mg1=url(compile('src/lib/queue/mg1-model.ts')),ggc=url(compile('src/lib/queue/ggc-model.ts').replace("'./mg1-model'",JSON.stringify(mg1)))
let code=compile('src/lib/queue/queue-service.ts').replace("import 'server-only';",'')
const paymentUrl=url(compile('src/lib/kiosk/payment.ts'));const workflowUrl=url(compile('src/lib/sop/workflow.ts').replace("'../kiosk/payment'",JSON.stringify(paymentUrl)))
const imports={'@/lib/sop/workflow':workflowUrl,'@/lib/sop/settings-server':url("export const loadSopSettings=async()=>({policy:{dispatchMode:'deadline-aware',completionBufferMinutes:0}});"),'@/lib/supabase/admin':url('export const supabaseAdmin=globalThis.__paymentQueueDb;'),'./ggc-model':ggc,'./scheduling':url(compile('src/lib/queue/scheduling.ts').replace("'./order-sort'",JSON.stringify(url(compile('src/lib/queue/order-sort.ts'))))),'@/lib/supabase/relations':url(compile('src/lib/supabase/relations.ts')),'@/lib/kiosk/payment':url(compile('src/lib/kiosk/payment.ts'))}
imports['./tandem-model']=url(compile('src/lib/queue/tandem-model.ts').replace("'./ggc-model'",JSON.stringify(ggc)))
imports['./queue-resources']=url('export const loadQueueResources=async()=>({activeAdmins:1,activePrinters:1,pagesPerMinute:10})')
imports['./walk-in-arrivals']=url(`export const SCHEDULED_FILTER='{"Transaction Type":"schedule"}';export const loadWalkInArrivals=async()=>${JSON.stringify(arrivals)}`)
imports['@/lib/kiosk/print-options']=url(compile('src/lib/kiosk/print-options.ts').replace("'@/lib/printing/page-layout'",JSON.stringify(url(compile('src/lib/printing/page-layout.ts')))))
for(const [name,replacement]of Object.entries(imports))code=code.replaceAll("'"+name+"'",JSON.stringify(replacement))
const {loadQueueSnapshot}=await import(url(code))

test('wallet requests waiting for approval consume no queue position or workload; approval admits the same request',async()=>{
  const before=await loadQueueSnapshot()
  assert.deepEqual(before.orders.map(row=>row.id),['cash']);assert.equal(before.plan.some(row=>row.id==='wallet'),false)
  wallet.is_paid=true
  const after=await loadQueueSnapshot()
  assert.deepEqual(after.orders.map(row=>row.id),['cash','wallet']);assert.equal(after.plan.some(row=>row.id==='wallet'),true)
  assert.equal(after.metrics.arrivalRatePerMinute,before.metrics.arrivalRatePerMinute)
})

test('Walk-in statistics are filtered in the database before Scheduled history consumes the sample limit',async()=>{
  const fixtureNow=Date.now(),due=new Date(fixtureNow+3600000).toISOString(),scheduledOptions={'Transaction Type':'schedule','Pickup At':due}
  extraRows.push({...cash,id:'scheduled-active',service_options:scheduledOptions,is_paid:true})
  const completed={source:'kiosk',created_at:new Date(fixtureNow-900000).toISOString(),started_at:new Date(fixtureNow-600000).toISOString(),completed_at:new Date(fixtureNow-300000).toISOString(),estimated_duration_minutes:5}
  for(let n=0;n<600;n++)completedRows.push({...completed,id:'scheduled-'+n,order_number:'S-'+n,source:'online',service_options:scheduledOptions,created_at:new Date(fixtureNow-2100000).toISOString(),started_at:new Date(fixtureNow-1800000).toISOString()})
  completedRows.push({...completed,id:'walkin-completed',order_number:'W-1',service_options:{'Transaction Type':'walk-in'},pricing_quote:{pages:Array(10).fill({}),copies:2}})
  const walk=await loadQueueSnapshot('walk-in')
  assert.deepEqual(walk.orders.map(row=>row.id),['cash','wallet']);assert.equal(walk.observations.length,1);assert.equal(walk.metrics.averageServiceMinutes,5)
  assert.equal(walk.metrics.printerRate,.5)
  const scheduled=await loadQueueSnapshot('schedule')
  assert.deepEqual(scheduled.orders.map(row=>row.id),['scheduled-active']);assert.equal(scheduled.observations.length,1)
  assert.deepEqual(scheduled.metrics,walk.metrics)
  assert.equal(laneFilters.filter(method=>method==='contains').length,1)
})
