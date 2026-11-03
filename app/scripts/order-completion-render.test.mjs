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
  [path.resolve('src/lib/admin/read-client.ts'),url('export const getAdminDashboardAction=async()=>({});export const getAdminOrderDetailAction=async()=>({});export const scanAdminPrintersAction=async()=>({});export const getWindowsPrintJobsAction=async()=>({});')],
  [path.resolve('src/components/admin/use-admin-data.ts'),url("export function useAdminData(){const s=globalThis.__completionRender;const data=s.board?s.rows:s.calls++%2===0?s.data:[];return {data,loading:false,error:null,updatedAt:null,refresh:async()=>{},refreshIntervalSeconds:15}}")],
  [path.resolve('src/components/admin/use-admin-printers.ts'),url("export function useAdminPrinters(){return {data:{printers:[],virtualPrinters:[]},loading:false,error:null,updatedAt:null,refresh:async()=>{},refreshIntervalSeconds:30}}")],
  [path.resolve('src/components/admin/printer-status-panel.tsx'),url('export default ()=>null')],
  [path.resolve('src/components/admin/data-health-panel.tsx'),url('export default ()=>null')],
  [path.resolve('src/components/admin/sop-order-checks.tsx'),url('export const SopOrderChecks=()=>null')],
  [path.resolve('src/components/admin/print-recovery.tsx'),url('export const PrintRecovery=()=>null')],
  [path.resolve('src/components/preview/document-preview.tsx'),url('export const DocumentPreview=()=>null')],
  [path.resolve('src/lib/actions/order-payment.ts'),url('export const verifyOrderPaymentAction=async()=>({ok:false})')],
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
test('completed board links open the completed summary and collected orders stay archived',()=>{
  const order={...fixture.data.order,status:'completed'}
  const html=renderToStaticMarkup(createElement(OrderProgressAction,{order,refresh:async()=>{}}))
  assert.match(html,/\/completed#completed-order/);assert.match(html,/View completed order/)
  assert.match(html,/Marked complete/)
  fixture.data.order.status='collected'
  const action=renderToStaticMarkup(createElement(OrderProgressAction,{order:fixture.data.order,refresh:async()=>{}}))
  assert.match(action,/View completed order/);assert.doesNotMatch(action,/Confirm Print/)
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

test('the actual dashboard keeps ongoing/output-check orders in Printing and only confirmed output in Complete orders',async()=>{
  const {default:Dashboard}=await import(await moduleUrl('src/app/(admin)/admin/page.tsx'))
  fixture.board=true
  fixture.rows=['pending','processing','finishing','completed'].map((status,index)=>({...fixture.data.order,id:id.slice(0,-1)+index,status,order_number:['WAITING','IN-PROGRESS','OUTPUT-CHECK','READY-ORDER'][index]}))
  try{
    const html=renderToStaticMarkup(createElement(Dashboard))
    const printing=html.match(/<section[^>]*ref-tone-purple[^>]*>([\s\S]*?)<\/section>/)[1]
    const completed=html.match(/<section[^>]*ref-tone-green[^>]*>([\s\S]*?)<\/section>/)[1]
    assert.match(printing,/IN-PROGRESS/);assert.match(printing,/OUTPUT-CHECK/);assert.match(printing,/Mark as complete/)
    assert.doesNotMatch(printing,/READY-ORDER|WAITING/)
    assert.match(completed,/READY-ORDER/);assert.match(completed,/Marked complete/);assert.match(completed,/\/completed#completed-order/)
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

test('queued board actions describe viewing automatic status rather than a manual print step',()=>{
  const html=renderToStaticMarkup(createElement(OrderProgressAction,{order:{...fixture.data.order,status:'queued'},refresh:async()=>{}}))
  assert.match(html,/View order status/);assert.doesNotMatch(html,/Confirm Print/)
})
