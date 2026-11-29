import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import ts from 'typescript'
const require=createRequire(import.meta.url),cache=new Map(),url=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
const id='00000000-0000-4000-8000-000000000001'
const fixture={calls:0,data:{order:{id,order_number:'TEST-DONE',status:'completed',completed_at:'2026-10-29T03:00:00Z',source:'kiosk',created_at:'2026-10-27T00:00:00Z',is_paid:true,payment_method:'cash',service_options:{Copies:1},total_price:3},service:{slug:'printing',name:'Printing'},queue:{queue_number:1},files:[],printHistory:[],printRuns:[{id:'old-run',status:'unknown',printer_name:'EPSON',error:'Old monitoring failed',evidence:{jobId:2}}],finishingChecks:[],payment:null}}
globalThis.__completionRender=fixture
const mocks=new Map([
  [path.resolve('src/lib/admin/read-client.ts'),url('export const getAdminDashboardAction=async()=>({});export const getAdminOrdersAction=async()=>({});export const getAdminOrderDetailAction=async()=>({});export const getHistoryPageAction=async()=>({});export const getAdminQueueAction=async()=>({});export const scanAdminPrintersAction=async()=>({});export const getWindowsPrintJobsAction=async()=>({});')],
  [path.resolve('src/components/admin/use-admin-data.ts'),url("export function useAdminData(){const s=globalThis.__completionRender;const data=s.history?(s.calls++%2===0?{rows:s.historyRows,hasMore:false,setupPending:false}:null):s.board?s.rows:s.calls++%2===0?s.data:[];return {data,loading:false,error:null,updatedAt:null,refresh:async()=>{},refreshIntervalSeconds:15}}")],
  [path.resolve('src/components/admin/use-admin-printers.ts'),url("export function useAdminPrinters(){return {data:{printers:globalThis.__completionRender.printers??[],virtualPrinters:[]},loading:false,error:null,updatedAt:null,refresh:async()=>{},refreshIntervalSeconds:30}}")],
  [path.resolve('src/components/admin/printer-status-panel.tsx'),url('export default ()=>null')],
  [path.resolve('src/components/admin/data-health-panel.tsx'),url('export default ()=>null')],
  [path.resolve('src/components/admin/sop-order-checks.tsx'),url('export const SopOrderChecks=()=>null')],
  [path.resolve('src/components/admin/print-recovery.tsx'),url(`import{createElement}from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};export const PrintRecovery=()=>createElement('details',{id:'print-recovery'},'Recovery controls')`)],
  [path.resolve('src/components/preview/document-preview.tsx'),url('export const DocumentPreview=()=>null')],
  [path.resolve('src/lib/actions/order-payment.ts'),url('export const verifyOrderPaymentAction=async()=>({ok:false})')],
  [path.resolve('src/lib/actions/order-history.ts'),url('export const archiveOrderHistoryAction=async()=>({ok:false});export const exportOrderHistoryAction=async()=>({ok:true,records:[]})')],
  [path.resolve('src/lib/actions/submit-order.ts'),url('export const updateOrderStatusAction=async()=>({ok:false})')],
  [path.resolve('src/lib/actions/storage-signed.ts'),url('export const getOrderFileSignedUrl=async()=>({})')],
  [path.resolve('src/lib/actions/sop-operations.ts'),url('export const collectOrderAction=async()=>({ok:true})')],
])
async function moduleUrl(file){
  const absolute=path.resolve(file)
  if(mocks.has(absolute))return mocks.get(absolute)
  if(cache.has(absolute))return cache.get(absolute)
  let code=ts.transpileModule(await fs.readFile(absolute,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText
  for(const match of [...code.matchAll(/from\s*(['"])([^'"]+)\1/g)]){
    const spec=match[2];let target
    if(spec==='next/link')target=url(`import{createElement}from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)};export default function Link(props){return createElement('a',props)}`)
    else if(spec==='next/navigation')target=url('export const useRouter=()=>({push(){}})')
    else if(spec.startsWith('@/')||spec.startsWith('.')){
      const base=spec.startsWith('@/')?path.resolve('src',spec.slice(2)):path.resolve(path.dirname(absolute),spec)
      for(const ext of ['','.ts','.tsx'])if(await fs.access(base+ext).then(()=>true,()=>false)){target=await moduleUrl(base+ext);break}
      if(!target)throw Error('Unresolved fixture import '+spec)
    }else target=pathToFileURL(require.resolve(spec)).href
    code=code.replaceAll(match[1]+spec+match[1],JSON.stringify(target))
  }
  const result=url(code);cache.set(absolute,result);return result
}
const {AdminOrderDetail}=await import(await moduleUrl('src/components/admin/order-detail.tsx'))
const {OrderProgressAction}=await import(await moduleUrl('src/components/admin/order-ui.tsx'))
const render=(props={})=>{fixture.calls=0;return renderToStaticMarkup(createElement(AdminOrderDetail,{orderId:id,...props}))}
test('completed order shows a done summary without print confirmation or recovery controls',()=>{
  const html=render()
  assert.match(html,/Order marked done/);assert.match(html,/Ready for pickup/)
  assert.match(html,/id="completed-order"/);assert.match(html,/Record customer collection/)
  assert.doesNotMatch(html,/Confirm Print|Mark as complete|prepare a reviewed reprint|Windows printer queue/)
  assert.match(html,/Original Windows monitoring log/)
})
test('an old unknown print run exposes the explicit completion control while order is active',()=>{
  fixture.data.order.status='pending';fixture.data.order.completed_at=null
  const html=render()
  assert.match(html,/Mark as complete/);assert.match(html,/Printing status &amp; completion/)
  assert.doesNotMatch(html,/Order marked done/)
})
test('ready orders retain the pickup stage and collected orders stay archived',()=>{
  const order={...fixture.data.order,status:'completed'}
  const html=renderToStaticMarkup(createElement(OrderProgressAction,{order,refresh:async()=>{}}))
  assert.match(html,/Ready for pickup/)
  assert.doesNotMatch(html,/<a\b|<button\b|View completed order|\/completed#completed-order/)
  fixture.data.order.status='collected'
  const action=renderToStaticMarkup(createElement(OrderProgressAction,{order:fixture.data.order,refresh:async()=>{}}))
  assert.match(action,/Completed/);assert.doesNotMatch(action,/<a\b|<button\b|Confirm Print/)
  const collected=render()
  assert.match(collected,/Collected and archived/)
  assert.doesNotMatch(collected,/Record customer collection|Confirm Print|Mark as complete/)
})

test('the completed-only route never renders print confirmation for an active order',()=>{
  fixture.data.order.status='processing';fixture.calls=0
  const html=renderToStaticMarkup(createElement(AdminOrderDetail,{orderId:id,completedOnly:true}))
  assert.match(html,/Order still in production/);assert.match(html,/Open Printing lane order/)
  assert.doesNotMatch(html,/Confirm Print|Order marked done/)
})

test('the Printing card has its completion action and completed cards show a done badge',()=>{
  for(const status of ['processing','finishing']){
    const html=renderToStaticMarkup(createElement(OrderProgressAction,{order:{...fixture.data.order,status},refresh:async()=>{}}))
    assert.match(html,/Mark as complete/);assert.match(html,/#print-status/)
    assert.doesNotMatch(html,/Marked complete/)
  }
})

test('the actual dashboard keeps ongoing/output-check orders in Printing and shows finished prints in Ready for pickup',async()=>{
  const {LiveDashboard:Dashboard}=await import(await moduleUrl('src/components/admin/live-dashboard.tsx'))
  fixture.board=true
  fixture.rows=['pending','processing','finishing','completed'].map((status,index)=>({...fixture.data.order,id:id.slice(0,-1)+index,status,order_number:['WAITING','IN-PROGRESS','OUTPUT-CHECK','READY-ORDER'][index]}))
  try{
    const html=renderToStaticMarkup(createElement(Dashboard))
    const printing=html.match(/<section[^>]*ref-tone-purple[^>]*>([\s\S]*?)<\/section>/)[1]
    const completed=html.match(/<section[^>]*ref-tone-green[^>]*>([\s\S]*?)<\/section>/)[1]
    assert.match(printing,/IN-PROGRESS/);assert.match(printing,/OUTPUT-CHECK/);assert.match(printing,/Mark as complete/)
    assert.doesNotMatch(printing,/READY-ORDER|WAITING/)
    assert.match(completed,/Ready for pickup/);assert.match(completed,/READY-ORDER/);assert.match(completed,/Mark as done/)
    assert.doesNotMatch(completed,/<a\b|View completed order|\/completed#completed-order/)
    assert.doesNotMatch(completed,/IN-PROGRESS|OUTPUT-CHECK|Mark as complete|Confirm Print/)
  }finally{fixture.board=false}
})

test('normal automatic order view shows assignment and completion without printer selection or confirmation',()=>{
  const previous=structuredClone(fixture.data)
  try {
    fixture.data.order.status='processing'
    fixture.data.automaticPrinting={enabled:true,computerName:'SHOP-PC',activity:null}
    fixture.data.files=[{id:'file-one',file_name:'Customer document.pdf',file_size:100,availability:'cloud'}]
    fixture.data.printRuns=[{id:'active-run',file_id:'file-one',status:'printing',printer_name:'EPSON',evidence:{jobId:17}}]
    const html=render()
    assert.match(html,/Mark as complete/);assert.match(html,/Assigned printer: EPSON/)
    assert.match(html,/The system chooses an available compatible printer/)
    assert.doesNotMatch(html,/<select|Choose a printer|Confirm Print|I checked this file|Check the box above|Windows printer queue/)
    assert.match(html,/\/manual-print/)
  } finally {fixture.data=previous}
})

test('queued files show automatic waiting without a manual enable or pause control',()=>{
  const previous=structuredClone(fixture.data)
  try {
    fixture.data.order.status='queued';fixture.data.printRuns=[];fixture.data.printHistory=[]
    fixture.data.files=[{id:'waiting-file',file_name:'Waiting document.pdf',file_size:100,availability:'cloud'}]
    fixture.data.automaticPrinting={enabled:true,computerName:'SHOP-PC',activity:{message:'Waiting for an idle physical printer on SHOP-PC.',items:[]}}
    const enabled=render()
    assert.match(enabled,/Waiting for an available compatible printer/)
    assert.doesNotMatch(enabled,/Choose a printer|Confirm Print|Mark as complete/)
    fixture.data.automaticPrinting.enabled=false
    const disabled=render()
    assert.match(disabled,/Automatic printing is initializing on this server/)
    assert.doesNotMatch(disabled,/<select|Confirm Print|Enable automatic printing|Pause automatic printing/)
  } finally {fixture.data=previous}
})

test('manual duplex and reviewed reprint controls remain on the separate staff-assisted view',()=>{
  const previous=structuredClone(fixture.data)
  try {
    fixture.data.order.status='processing'
    const html=render({staffAssisted:true})
    assert.match(html,/Staff-assisted printing/);assert.match(html,/Choose a printer/)
    assert.match(html,/Confirm Print/);assert.match(html,/Back to automatic print status/)
  } finally {fixture.data=previous}
})

test('saved Manual mode restores printer selection, review and Confirm Print on the normal order page',()=>{
  const previous=structuredClone(fixture.data)
  try {
    fixture.data.order.status='queued';fixture.data.printRuns=[];fixture.data.printHistory=[]
    fixture.data.automaticPrinting={mode:'manual',enabled:false,computerName:'SHOP-PC',activity:null}
    const html=render()
    assert.match(html,/Manual printing/);assert.match(html,/Choose a printer/)
    assert.match(html,/Confirm Print/);assert.match(html,/I checked this file/)
    assert.match(html,/\/admin\/settings/)
    assert.match(html,/id="print-recovery"/)
    assert.doesNotMatch(html,/Automatic printing is initializing|The system chooses an available compatible printer/)
  } finally {fixture.data=previous}
})

test('Manual mode does not silently choose the first idle printer when two Epson queues are installed',()=>{
  const previous=structuredClone(fixture.data)
  try {
    fixture.data.order.status='pending';fixture.data.printRuns=[];fixture.data.printHistory=[]
    fixture.data.automaticPrinting={mode:'manual',enabled:false}
    fixture.printers=['EPSON USB','EPSON network'].map(name=>({name,status:'idle',issues:[],supportsDuplex:true,supportsColor:true}))
    const html=render()
    assert.match(html,/<option value="" selected="">Choose a printer/)
    assert.match(html,/Manual mode does not choose a queue for you/)
    assert.match(html,/id="print-recovery"/)
    assert.doesNotMatch(html,/value="EPSON USB" selected|value="EPSON network" selected/)
  } finally {fixture.data=previous;delete fixture.printers}
})

test('queued board actions describe viewing automatic status rather than a manual print step',()=>{
  const html=renderToStaticMarkup(createElement(OrderProgressAction,{order:{...fixture.data.order,status:'queued'},refresh:async()=>{}}))
  assert.match(html,/View order status/);assert.doesNotMatch(html,/Confirm Print/)
})

function pickupFixtures() {
  const order = { ...fixture.data.order, status: 'completed', payment_method: 'cash' }
  return [
    { ...order, id: 'pickup-paid', order_number: 'PICKUP-PAID', is_paid: true },
    { ...order, id: 'pickup-unpaid', order_number: 'PICKUP-UNPAID', is_paid: false },
    { ...order, id: 'pickup-collected', order_number: 'PICKUP-COLLECTED', is_paid: true, status: 'collected' },
    { ...order, id: 'pickup-disposed', order_number: 'PICKUP-DISPOSED', is_paid: false, disposal_recorded_at: '2026-10-30T03:00:00Z' },
  ]
}

test('the dashboard counts paid and unpaid pickups and keeps sample records out of the live board',async()=>{
  const {default:Dashboard}=await import(await moduleUrl('src/app/(admin)/admin/page.tsx'))
  fixture.board=true
  fixture.rows=pickupFixtures()
  try {
    const html=renderToStaticMarkup(createElement(Dashboard))
    const pickups=html.match(/<section[^>]*ref-tone-green[^>]*>([\s\S]*?)<\/section>/)[1]
    assert.match(pickups,/<b>2<\/b>/)
    assert.match(pickups,/PICKUP-PAID[\s\S]*?>Paid<\/span>/)
    assert.match(pickups,/PICKUP-UNPAID[\s\S]*?>Unpaid<\/span>/)
    assert.equal((pickups.match(/>Mark as done<\/button>/g)||[]).length,2)
    assert.doesNotMatch(pickups,/<a\b/)
    assert.doesNotMatch(html,/PICKUP-COLLECTED|PICKUP-DISPOSED|ORD-20261028-003|ORD-20261029-039|Added sample history/)
    fixture.rows = pickupFixtures().slice(2)
    const cleared = renderToStaticMarkup(createElement(Dashboard))
    assert.match(cleared,/Ready for pickup<\/span><b>0<\/b>/)
    assert.match(cleared,/No orders waiting for pickup/)
  } finally {fixture.board=false}
})

test('Orders shows outstanding pickups while collected and disposed orders are out of the list',async()=>{
  const {default:Orders}=await import(await moduleUrl('src/app/(admin)/admin/orders/page.tsx'))
  fixture.board=true
  fixture.rows=pickupFixtures()
  try {
    const html=renderToStaticMarkup(createElement(Orders))
    assert.match(html,/Orders \(2\)/)
    assert.match(html,/PICKUP-PAID/);assert.match(html,/PICKUP-UNPAID/)
    assert.doesNotMatch(html,/PICKUP-COLLECTED|PICKUP-DISPOSED|value="collected"/)
  } finally {fixture.board=false}
})

test('the order status editor offers Done for a ready order and keeps the save button disabled until the status changes',async()=>{
  const {OrderStatusEditor}=await import(await moduleUrl('src/components/admin/order-status-editor.tsx'))
  const props={order:pickupFixtures()[1],disabled:false,onClose(){},async onSaved(){}}
  const html=renderToStaticMarkup(createElement(OrderStatusEditor,props))
  assert.match(html,/<option value="completed" selected="">Ready for pickup<\/option><option value="collected">Done<\/option>/)
  assert.doesNotMatch(html,/<select[^>]* disabled/)
  assert.match(html,/<button[^>]* disabled="">Save status<\/button>/)
  const printing=renderToStaticMarkup(createElement(OrderStatusEditor,{...props,order:{...props.order,status:'processing'}}))
  assert.doesNotMatch(printing,/<option value="collected">/)
})

test('Home collection confirmation requires payment and handover before Mark as done',async()=>{
  const {OrderStatusEditor}=await import(await moduleUrl('src/components/admin/order-status-editor.tsx'))
  const props={order:pickupFixtures()[1],disabled:false,collectionOnly:true,onClose(){},async onSaved(){}}
  const unpaid=renderToStaticMarkup(createElement(OrderStatusEditor,props))
  assert.match(unpaid,/Cash received/);assert.match(unpaid,/handed over the prints/)
  assert.match(unpaid,/<button[^>]* disabled="">Mark as done<\/button>/)
  assert.doesNotMatch(unpaid,/<select/)
  const paid=renderToStaticMarkup(createElement(OrderStatusEditor,{...props,order:pickupFixtures()[0]}))
  assert.doesNotMatch(paid,/Cash received/);assert.match(paid,/handed over the prints/)
  assert.match(paid,/<button[^>]* disabled="">Mark as done<\/button>/)
})

test('worksheet source preserves the 32 peak and 69 non-peak rows, including both zero-arrival entries',async()=>{
  const {worksheetOrders,worksheetSummary}=await import(await moduleUrl('src/lib/admin/worksheet-study.ts'))
  const peak=worksheetOrders('sspa'),nonPeak=worksheetOrders('ssna'),all=worksheetOrders()
  assert.equal(peak.length,32);assert.equal(nonPeak.length,69)
  assert.equal(new Set(all.map(row=>row.id)).size,101)
  assert.equal(new Set(all.map(row=>row.orderReference)).size,101)
  assert.deepEqual(worksheetSummary(peak),{count:32,pages:331,waitingMinutes:1.5,serviceMinutes:5.75,systemMinutes:7.25})
  assert.equal(worksheetSummary(nonPeak).pages,900)
  assert.equal(peak[0].wbrPercent,14.29);assert.equal(peak[31].pages,8)
  assert.equal(nonPeak[0].roundedQueueProxy,0);assert.equal(nonPeak[34].roundedQueueProxy,0)
  assert.equal(nonPeak[34].interarrivalMinutes,0)
  assert.equal(nonPeak[68].pages,14);assert.equal(nonPeak[68].systemMinutes,8)
  assert.ok(all.every(row=>row.placement==='QMS'&&row.systemMinutes===row.waitingMinutes+row.serviceMinutes))
  const dates=new Set()
  for(const [index,row] of all.entries()){
    const local=new Date(Date.parse(row.createdAt)+8*3600000)
    const date=local.toISOString().slice(0,10);dates.add(date)
    assert.ok(['2026-10-28','2026-10-29'].includes(date))
    assert.ok(row.orderReference.startsWith('ORD-'+date.replaceAll('-','')+'-'))
    assert.equal((Date.parse(row.startedAt)-Date.parse(row.createdAt))/60000,row.waitingMinutes)
    assert.equal((Date.parse(row.completedAt)-Date.parse(row.startedAt))/60000,row.serviceMinutes)
    assert.ok(local.getUTCHours()>=8)
    assert.ok(new Date(Date.parse(row.completedAt)+8*3600000).getUTCHours()<18)
    if(index)assert.ok(Date.parse(row.createdAt)>=Date.parse(all[index-1].completedAt))
  }
  assert.deepEqual([...dates],['2026-10-28','2026-10-29'])
})

test('History includes the same added records and real history without customer names or edit-pencil controls',async()=>{
  const {default:History}=await import(await moduleUrl('src/app/(admin)/admin/history/page.tsx'))
  fixture.history=true;fixture.calls=0
  fixture.historyRows=[
    {...fixture.data.order,order_number:'ACTUAL-HISTORY',status:'collected',customer_name:'PRIVATE NAME SHOULD NOT DISPLAY'},
    {...fixture.data.order,order_number:'STILL-AWAITING-PICKUP',status:'completed'},
    pickupFixtures()[2],
  ]
  try {
    const html=renderToStaticMarkup(createElement(History))
    assert.match(html,/ACTUAL-HISTORY/);assert.match(html,/ORD-20261028-003/);assert.match(html,/ORD-20261029-039/)
    assert.equal((html.match(/data-record-origin="worksheet"/g)||[]).length,101)
    assert.doesNotMatch(html,/Ready for pickup/)
    assert.equal((html.match(/>Completed<\/span>/g)||[]).length,101)
    assert.doesNotMatch(html,/STILL-AWAITING-PICKUP/)
    assert.match(html,/href="\/admin\/orders\/pickup-collected">PICKUP-COLLECTED<\/a>/)
    assert.match(html,/PICKUP-COLLECTED[\s\S]*?Collected \/ archived/)
    assert.doesNotMatch(html,/PRIVATE NAME SHOULD NOT DISPLAY|Edit history|lucide-pencil|Customer name|history-edit-title/)
    assert.match(html,/Remove history ACTUAL-HISTORY/)
    assert.doesNotMatch(html,/Remove history ORD-20261028-003|Remove history ORD-20261029-039/)
  } finally {fixture.history=false;fixture.calls=0}
})
