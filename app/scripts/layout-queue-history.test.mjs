import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import * as mupdf from 'mupdf'
import { PDFDocument } from 'pdf-lib'
import { typescriptLoader } from './lib/load-typescript.mjs'
const dataUrl = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const load = typescriptLoader(new Map([[path.resolve('src/lib/editor/office-preview-server.ts'), dataUrl('export async function exportOfficePreview(){throw Error("Not an Office fixture")}')]]))
const { prepareFilePdf } = await load('src/lib/printing/file-pdf.ts')
const { readPageLayout, positionedImage, imageLayoutKey, MM } = await load('src/lib/printing/page-layout.ts')
const { sortOrders, criticalPathMinutes } = await load('src/lib/queue/order-sort.ts')
const { parseHistoryImport } = await load('src/lib/admin/history-record.ts')
const { customerOptionVisible, restoreConfiguredOptions } = await load('src/lib/kiosk/print-options.ts')
function pixels(pdf) {
  const doc=mupdf.Document.openDocument(pdf,'application/pdf'),page=doc.loadPage(0),pix=page.toPixmap([1,0,0,1,0,0],mupdf.ColorSpace.DeviceRGB,false)
  try{return {data:new Uint8Array(pix.getPixels()),width:pix.getWidth(),height:pix.getHeight()}}finally{pix.destroy();page.destroy();doc.destroy()}
}
function redCenter(image) {let sumX=0,sumY=0,n=0;for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){const i=(y*image.width+x)*3;if(image.data[i]>180&&image.data[i+1]<80&&image.data[i+2]<80){sumX+=x;sumY+=y;n++}}return {x:sumX/n,y:sumY/n,n}}
test('saved image offsets move real PDF pixels in millimetres and preserve aspect ratio',async()=>{
  const png=await sharp({create:{width:120,height:60,channels:3,background:'#ff0000'}}).png().toBuffer(),key=imageLayoutKey('photo.png',png.length)
  const options={'Paper Size':'A4','Photo Size':'2x2'}
  const centered=redCenter(pixels(await prepareFilePdf(png,'photo.png','image/png',options)))
  const moved=redCenter(pixels(await prepareFilePdf(png,'photo.png','image/png',{...options,'Page layout':JSON.stringify({images:{[key]:{x:15,y:20}}})})))
  assert.ok(Math.abs(moved.x-centered.x-15*MM)<1);assert.ok(Math.abs(moved.y-centered.y-20*MM)<1);assert.ok(Math.abs(moved.n-centered.n)<600)
  const clamped=positionedImage(144,72,595.28,841.89,18,{x:400,y:-400});assert.ok(clamped.x+clamped.width<=595.28-18);assert.ok(clamped.y+clamped.height<=841.89-18);assert.equal(clamped.width/clamped.height,2)
})
test('solid, dashed and dotted borders appear in the printable inset of the actual PDF',async()=>{
  const pdf=await PDFDocument.create();pdf.addPage([595.28,841.89]);const original=Buffer.from(await pdf.save())
  for(const style of ['solid','dashed','dotted']) {
    const bytes=await prepareFilePdf(original,'source.pdf','application/pdf',{'Page layout':JSON.stringify({border:{enabled:true,style,width:2,color:'#0000ff',inset:10}})})
    const image=pixels(bytes);let blue=0;for(let i=0;i<image.data.length;i+=3)if(image.data[i]<100&&image.data[i+1]<100&&image.data[i+2]>180)blue++
    assert.ok(blue>500,style);assert.equal(image.data[0],255)
  }
  assert.deepEqual(await prepareFilePdf(original,'source.pdf','application/pdf',{}),original)
})
test('landscape layout is generated in the saved PDF; invalid layouts cannot reach printing',async()=>{
  const png=await sharp({create:{width:120,height:60,channels:3,background:'red'}}).png().toBuffer()
  const bytes=await prepareFilePdf(png,'photo.png','image/png',{'Page layout':JSON.stringify({orientation:'landscape'})})
  const pdf=await PDFDocument.load(bytes);assert.ok(pdf.getPage(0).getWidth()>pdf.getPage(0).getHeight())
  for(const value of ['[]','null','{"orientation":"sideways"}','{"images":{"a":{"x":null,"y":1}}}','{"border":{"enabled":true,"style":"solid","width":1,"color":"blue","inset":0}}'])assert.throws(()=>readPageLayout(value))
})
test('customer controls exclude duplex and old drafts cannot restore a hidden duplex selection',()=>{
  assert.equal(customerOptionVisible({name:'Back to back'}),false);assert.equal(customerOptionVisible({name:'Duplex'}),false)
  assert.equal(restoreConfiguredOptions([{name:'Back to back',optionType:'toggle',choices:[]}],{'Back to back':'Yes'})['Back to back'],undefined)
})
const orders=[
  {id:'b',order_number:'ORD-10',created_at:'2026-10-26T01:00:00Z',estimated_duration_minutes:12,pickupAt:null,dispatch:{position:2},service_options:{}},
  {id:'a',order_number:'ORD-2',created_at:'2026-10-26T02:00:00Z',estimated_duration_minutes:3,pickupAt:'2026-10-27T03:00:00Z',dispatch:{position:1},service_options:{}},
  {id:'c',order_number:'ORD-11',created_at:'2026-10-26T03:00:00Z',estimated_duration_minutes:6,pickupAt:'2026-10-27T01:00:00Z',dispatch:{position:3},service_options:{}},
]
test('all applicable queue sorts have deterministic sequences and keep missing deadlines last',()=>{
  const ids=method=>sortOrders(orders,method).map(o=>o.id).join('')
  assert.equal(ids('dispatch'),'abc');assert.equal(ids('id'),'abc');assert.equal(ids('fifo'),'bac');assert.equal(ids('lifo'),'cab')
  assert.equal(ids('edd'),'cab');assert.equal(ids('ldd'),'acb');assert.equal(ids('spt'),'acb');assert.equal(ids('lpt'),'bca')
  assert.equal(orders[0].id,'b')
})
test('CPM calculates real dependency paths and rejects missing, cyclic or invented dependencies',()=>{
  assert.equal(criticalPathMinutes([{id:'prepare',minutes:2,dependsOn:[]},{id:'print',minutes:8,dependsOn:['prepare']},{id:'bind',minutes:3,dependsOn:['print']},{id:'parallel-check',minutes:5,dependsOn:['prepare']}]),13)
  assert.throws(()=>criticalPathMinutes([]),/requires/)
  assert.throws(()=>criticalPathMinutes([{id:'a',minutes:1,dependsOn:['b']},{id:'b',minutes:1,dependsOn:['a']}]),/cycle/)
  assert.throws(()=>criticalPathMinutes([{id:'a',minutes:1,dependsOn:['missing']}]),/missing/)
})
test('history import validates types, workflow dates, required completion evidence and duplicate IDs',()=>{
  const record={id:randomUUID(),order_number:'OLD-1',source:'online',status:'completed',created_at:'2026-09-01T01:00:00Z',completed_at:'2026-09-01T02:00:00Z',service_options:{Copies:1},total_price:5,is_paid:true}
  assert.equal(parseHistoryImport(JSON.stringify({records:[record]}))[0].order_number,'OLD-1')
  for(const patch of [{completed_at:null},{status:'processing'},{total_price:'5'},{completed_at:'2026-08-01T01:00:00Z'}])assert.throws(()=>parseHistoryImport(JSON.stringify([{...record,...patch}])))
  assert.throws(()=>parseHistoryImport(JSON.stringify([record,record])),/duplicate/)
})
