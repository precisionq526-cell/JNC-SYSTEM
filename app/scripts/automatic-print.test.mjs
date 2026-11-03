import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {hostname} from 'node:os'
import {randomUUID} from 'node:crypto'
import {typescriptLoader} from './lib/load-typescript.mjs'

const url = source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64')
const local = new Map(), calls = [], queries = []
let orders = [], runs = [], history = [], queue = 1, scanError = false, fail = false
const printer = (name,patch={})=>({name,driverName:'EPSON',portName:'USB001',status:'idle',issues:[],isDefault:false,isVirtual:false,paperNames:['A4'],supportsColor:true,supportsDuplex:true,paperSizes:[{name:'A4',kind:9,width:827,height:1169}],...patch})
let printers = []
globalThis.__automaticFixture={local,calls,query(table){
  const record={table,offset:0,end:99,filters:[]};queries.push(record)
  const result=()=>({data:table==='queue_settings'?{active_servers:queue}:table==='orders'?orders.slice(record.offset,record.end+1):table==='order_print_runs'?runs:history,error:null})
  const builder={select(){return this},eq(...args){record.filters.push(args);return this},in(){return this},order(){return this},range(start,end){record.offset=start;record.end=end;return this},limit(){return this},abortSignal(){return this},single:async()=>result(),then(yes,no){return Promise.resolve(result()).then(yes,no)}}
  return builder
},scan(){if(scanError)throw Error('Windows unavailable');return {printers,virtualPrinters:[],spoolerRunning:true}},async send(input,actor){calls.push({input,actor});if(fail)throw Error('Uncertain Windows submission');runs.push({file_id:input.fileId})}}
const overrides = new Map([
  [path.resolve('src/lib/sop/local-store.ts'),url(`const s=globalThis.__automaticFixture;export const cachedValue=key=>s.local.has(key)?{value:s.local.get(key)}:null;export const cacheValue=(key,value)=>s.local.set(key,value);export const runtimePath=()=>'.runtime-test';`)],
  [path.resolve('src/lib/supabase/admin.ts'),url(`export const supabaseAdmin={from:table=>globalThis.__automaticFixture.query(table)}`)],
  [path.resolve('src/lib/hardware/windows-printers.ts'),url(`export const scanWindowsPrinters=async()=>globalThis.__automaticFixture.scan()`)],
  [path.resolve('src/lib/printing/print-setup.ts'),url(`export const checkPrintSetup=async()=>({ready:true,issues:[]})`)],
  [path.resolve('src/lib/printing/send-to-printer.ts'),url(`export const sendAutomaticOrderToPrinter=(input,actor)=>globalThis.__automaticFixture.send(input,actor)`)],
])
const load=typescriptLoader(overrides)
const {runAutomaticPrintWorker,automaticPrintingState,ensureAutomaticPrinting}=await load('src/lib/printing/automatic-print.ts')
const {chooseAutomaticPrinter,isAutomaticPrinterReady}=await load('src/lib/printing/automatic-printer.ts')
const order = patch=>({id:randomUUID(),order_number:'TEST-'+randomUUID().slice(0,5),status:'pending',is_paid:true,payment_method:'cash',service_options:{Copies:1,'Paper Size':'A4'},order_files:[{id:randomUUID()}],...patch})
function fixture(){
  local.clear();calls.length=0;queries.length=0;orders=[];runs=[];history=[];queue=1;printers=[printer('A'),printer('B')];fail=false;scanError=false
  delete globalThis.automaticPrintBusy;delete globalThis.automaticPrintCursor
  local.set('automatic-print:configuration',{enabled:true,actorId:'verified-admin',computerName:hostname(),revision:randomUUID()})
}

test('automatic selection excludes busy/unknown/offline queues and matches color, paper and automatic duplex',()=>{
  const options={'Paper Size':'A4','Print Color':'Colored','Back to back':'Yes'}
  for(const status of ['offline','printing','paused','unknown','error'])assert.equal(isAutomaticPrinterReady({status}),false)
  assert.equal(chooseAutomaticPrinter([printer('Busy',{status:'printing'}),printer('Mono',{supportsColor:false}),printer('Manual',{supportsDuplex:false}),printer('Wrong paper',{paperSizes:[{kind:1,width:850,height:1100}]}),printer('Ready')],options).name,'Ready')
  assert.equal(chooseAutomaticPrinter([printer('Unknown color',{supportsColor:null})],options),undefined)
})

test('released files print without a browser, use different printers, and are not sent again on the next poll',{skip:process.platform!=='win32'},async()=>{
  fixture();orders=[order(),order(),order()]
  await Promise.all([runAutomaticPrintWorker(),runAutomaticPrintWorker()])
  assert.equal(calls.length,2);assert.deepEqual(calls.map(row=>row.input.printerName),['A','B'])
  assert.equal(new Set(calls.map(row=>row.input.requestId)).size,2)
  for(const row of calls){assert.equal(row.actor,'verified-admin');assert.match(row.input.requestId,/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-a[\da-f]{3}-[\da-f]{12}$/);assert.equal(row.input.side,'all')}
  await runAutomaticPrintWorker();assert.equal(calls.length,3)
  await runAutomaticPrintWorker();assert.equal(calls.length,3)
})

test('payment and student holds, previous failed/unknown runs, and legacy print history never become automatic reprints',{skip:process.platform!=='win32'},async()=>{
  fixture()
  const prior=order(),legacy=order(),cash=order({is_paid:false}),wallet=order({is_paid:false,payment_method:'gcash'}),student=order({student_status:'pending'})
  orders=[prior,legacy,wallet,student,cash];runs=[{file_id:prior.order_files[0].id}];history=[{entity_id:legacy.order_files[0].id,metadata:{fileId:legacy.order_files[0].id}}]
  await runAutomaticPrintWorker()
  assert.equal(calls.length,1);assert.equal(calls[0].input.orderId,cash.id)
})

test('paused processing, disabled/copied configuration, and an unavailable Windows scan never send a job',{skip:process.platform!=='win32'},async()=>{
  fixture();orders=[order()];queue=0;await runAutomaticPrintWorker();assert.equal(calls.length,0)
  queue=1;local.set('automatic-print:configuration',{enabled:true,computerName:'ANOTHER-PC'});await runAutomaticPrintWorker();assert.equal(calls.length,0);assert.equal(automaticPrintingState().enabled,false)
  fixture();orders=[order()];scanError=true;await runAutomaticPrintWorker();assert.equal(calls.length,0)
  assert.match(local.get('automatic-print:activity').message,/Windows unavailable/)
})

test('busy and manual duplex orders wait without blocking another compatible order',{skip:process.platform!=='win32'},async()=>{
  fixture();printers=[printer('Manual',{supportsDuplex:false}),printer('Busy',{status:'printing'})]
  const manual=order({service_options:{'Back to back':'Yes'}}),simplex=order();orders=[manual,simplex]
  await runAutomaticPrintWorker();assert.equal(calls.length,1);assert.equal(calls[0].input.orderId,simplex.id)
})

test('a failed file backs off so other released orders can proceed',{skip:process.platform!=='win32'},async()=>{
  fixture();orders=[order(),order()];fail=true;await runAutomaticPrintWorker();assert.equal(calls.length,2)
  await runAutomaticPrintWorker();assert.equal(calls.length,2)
  assert.match(local.get('automatic-print:activity').items[0].message,/Uncertain Windows submission/)
  orders.push(order());fail=false;await runAutomaticPrintWorker();assert.equal(calls.length,3);assert.equal(calls.at(-1).input.orderId,orders[2].id)
})

test('more than 100 historical active orders cannot hide a new unprinted order',{skip:process.platform!=='win32'},async()=>{
  fixture();orders=Array.from({length:101},()=>order());runs=orders.slice(0,100).map(row=>({file_id:row.order_files[0].id}))
  await runAutomaticPrintWorker();assert.equal(calls.length,0)
  await runAutomaticPrintWorker();assert.equal(calls.length,1);assert.equal(calls[0].input.orderId,orders[100].id)
})

test('an old paused configuration resumes automatically without a manual switch',{skip:process.platform!=='win32'},async()=>{
  fixture();orders=[order()]
  local.get('automatic-print:configuration').enabled=false
  assert.equal(automaticPrintingState().enabled,true)
  await runAutomaticPrintWorker();assert.equal(calls.length,1)
})

test('verified admin initialization binds a fresh or moved server automatically',async()=>{
  fixture();local.clear()
  const previous=process.env.KIOSK_DISABLE_BACKGROUND_WORKERS
  process.env.KIOSK_DISABLE_BACKGROUND_WORKERS='1'
  try {
    const initialized=ensureAutomaticPrinting('new-verified-admin')
    assert.equal(initialized.enabled,true)
    assert.equal(local.get('automatic-print:configuration').actorId,'new-verified-admin')
    const revision=local.get('automatic-print:configuration').revision
    ensureAutomaticPrinting('another-admin')
    assert.equal(local.get('automatic-print:configuration').revision,revision)
    local.get('automatic-print:configuration').computerName='OLD-PC'
    ensureAutomaticPrinting('new-pc-admin')
    assert.equal(local.get('automatic-print:configuration').actorId,'new-pc-admin')
    assert.equal(automaticPrintingState().enabled,true)
  } finally {if(previous===undefined)delete process.env.KIOSK_DISABLE_BACKGROUND_WORKERS;else process.env.KIOSK_DISABLE_BACKGROUND_WORKERS=previous}
})
