import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { PDFDocument } from 'pdf-lib'

const moduleUrl = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const transpile = async file => ts.transpileModule(await fs.readFile(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const pdfUrl = pathToFileURL(createRequire(import.meta.url).resolve('pdf-lib')).href
const layoutUrl = moduleUrl(await transpile('src/lib/printing/page-layout.ts'))
const optionsUrl = moduleUrl((await transpile('src/lib/kiosk/print-options.ts')).replace("'@/lib/printing/page-layout'", JSON.stringify(layoutUrl)))
const planUrl = moduleUrl((await transpile('src/lib/printing/print-plan.ts')).replace("'@/lib/kiosk/print-options'", JSON.stringify(optionsUrl)))
const ledgerUrl = moduleUrl(await transpile('src/lib/printing/print-ledger.ts'))
const spoolUrl = moduleUrl((await transpile('src/lib/printing/spool-document.ts')).replace("'pdf-lib'", JSON.stringify(pdfUrl)))
const uuidUrl = moduleUrl(await transpile('src/lib/utils/uuid.ts'))
globalThis.printSubmissionTest = {}
const paymentUrl=moduleUrl(await transpile('src/lib/kiosk/payment.ts'));const workflowUrl=moduleUrl((await transpile('src/lib/sop/workflow.ts')).replace("'../kiosk/payment'",JSON.stringify(paymentUrl)))
const dependencies = {
  '@/lib/sop/workflow':workflowUrl,
  './windows-job-monitor': moduleUrl(`export async function observeWindowsPrint(input) {
    const state = globalThis.printSubmissionTest;
    if (!input.engine) return {requestId:input.requestId, printerName:input.printerName, jobId:17, state:state.previousState || 'unknown'};
    state.events.push('native-print');
    state.printCalls.push({executable:input.engine,args:['-print-settings',input.settings,input.documentPath]});
    state.spoolBytes.push(await (await import('node:fs/promises')).readFile(input.documentPath));
    return {requestId:input.requestId,printerName:input.printerName,jobId:['unknown','submitted'].includes(state.evidenceState) ? undefined : 17,state:state.evidenceState || 'accepted',...(state.evidenceState==='submitted'?{engine:'sumatra',exitCode:0}:{}),completionSource:state.evidenceState === 'completed' ? 'windows-event-307' : null};
  }`),
  '@/lib/admin/require-admin': moduleUrl(`export async function requireAdmin() { return { ok: true, userId: 'test-admin' }; }`),
  '@/lib/supabase/admin': moduleUrl(`export const supabaseAdmin = { rpc:async(name,args)=>{const state=globalThis.printSubmissionTest;state.rpc.push({name,args});state.events.push(name);return {data:name==='print_workflow_version'?(state.workflowVersion??6):1,error:name==='print_workflow_version'?state.contractError:name==='claim_order_print'?state.claimError:null}},from: table => ({ select(){return this},eq(){return this},async maybeSingle(){const state=globalThis.printSubmissionTest;return {data:table==='profiles'?{role:'admin'}:table==='order_print_runs'?{id:state.auditEvents[0]?.id,printer_name:'Test printer',created_at:new Date().toISOString()}:state.payment || {status:'pending',is_paid:false,payment_method:'cash'},error:state.paymentError || null}},upsert: async event => {
    globalThis.printSubmissionTest.auditEvents.push(event); return { error: null };
  } }) };`),
  '@/lib/hardware/windows-printers': moduleUrl(`export async function scanWindowsPrinters(options) {
    globalThis.printSubmissionTest.scans++;
    globalThis.printSubmissionTest.scanOptions=options;
    return { completionLoggingEnabled: globalThis.printSubmissionTest.logging, completionLoggingReadable: globalThis.printSubmissionTest.logReadable, printers: globalThis.printSubmissionTest.printers || [{ name: 'Test printer', status: globalThis.printSubmissionTest.printerStatus || 'idle', supportsDuplex: true, supportsColor: true,
      paperSizes: [{ kind: 9, width: 827, height: 1169 }] }] };
  }`),
  './order-renderer': moduleUrl(`export async function getOrderPrintPdf() {
    globalThis.printSubmissionTest.renders++; return globalThis.printSubmissionTest.rendered;
  }`),
  '@/lib/utils/uuid': uuidUrl,
  '@/lib/kiosk/payment': moduleUrl(await transpile('src/lib/kiosk/payment.ts')),
  './print-plan': planUrl,
  './printer-readiness': moduleUrl(await transpile('src/lib/printing/printer-readiness.ts')),
  '@/lib/queue/scheduled-production': moduleUrl('export const scheduledProductionGate=async()=>null; export const walkInProductionReservedHour=async()=>false'),
  './print-setup': moduleUrl((await transpile('src/lib/printing/print-setup.ts')).replace("import 'server-only';",'')),
  './automatic-printer': moduleUrl((await transpile('src/lib/printing/automatic-printer.ts')).replace("'./print-plan'",JSON.stringify(planUrl))),
  './print-ledger': ledgerUrl,
  './spool-document': spoolUrl,
  'pdf-lib': pdfUrl,
}
let source = (await transpile('src/lib/printing/send-to-printer.ts')).replace("import 'server-only';", '')
for (const [name, replacement] of Object.entries(dependencies)) source = source.replace("'" + name + "'", JSON.stringify(replacement))
const { sendOrderToPrinter, sendAutomaticOrderToPrinter } = await import(moduleUrl(source))

async function fixture(t) {
  const runtime = await fs.mkdtemp(path.join(os.tmpdir(), 'kiosk-print-submission-test-'))
  const priorRuntime = process.env.KIOSK_RUNTIME_PATH, priorExecutable = process.env.SUMATRA_PDF_PATH
  process.env.KIOSK_RUNTIME_PATH = runtime
  process.env.SUMATRA_PDF_PATH = path.join(runtime, 'test-engine')
  await fs.writeFile(process.env.SUMATRA_PDF_PATH, 'Test only; never executed')
  t.after(async () => {
    if (priorRuntime === undefined) delete process.env.KIOSK_RUNTIME_PATH; else process.env.KIOSK_RUNTIME_PATH = priorRuntime
    if (priorExecutable === undefined) delete process.env.SUMATRA_PDF_PATH; else process.env.SUMATRA_PDF_PATH = priorExecutable
    await fs.rm(runtime, { recursive: true, force: true })
  })
  const pdf = await PDFDocument.create()
  pdf.addPage([595.28, 841.89]); pdf.addPage([595.28, 841.89])
  const request = { requestId: randomUUID(), orderId: randomUUID(), fileId: randomUUID(), printerName: 'Test printer', side: 'all', manualCopy: 1, reverseBacks: true }
  const state = globalThis.printSubmissionTest = { printCalls: [], spoolBytes: [], auditEvents: [], rpc: [], events: [], scans: 0, renders: 0,
    rendered: { pdf: Buffer.from(await pdf.save()), order: { order_number: 'TEST', service_options: { Copies: 1 } }, file: { file_name: 'test.pdf' }, source: 'test' } }
  return { runtime, request, state }
}

test('one-copy submissions across new browser IDs call the print engine and record history once', async t => {
  const { request, state } = await fixture(t)
  const receipt = await sendOrderToPrinter(request)
  for (let attempt = 0; attempt < 3; attempt++) assert.deepEqual(await sendOrderToPrinter({ ...request, requestId: randomUUID() }), receipt)
  assert.equal(state.printCalls.length, 1); assert.equal(state.auditEvents.length, 1)
  assert.equal(state.scans, 1); assert.equal(state.renders, 1)
  assert.deepEqual(state.scanOptions,{force:true,printerName:'Test printer'})
  assert.equal((await PDFDocument.load(state.spoolBytes[0])).getPageCount(), 2)
  assert.match(state.printCalls[0].args[state.printCalls[0].args.indexOf('-print-settings') + 1], /,1x$/)
  assert.equal(receipt.copies, 1)
})

test('a mode change during automatic preflight stops before reservation and manual printing still works',async t=>{
  const {request,state}=await fixture(t)
  await assert.rejects(()=>sendAutomaticOrderToPrinter(request,'test-admin',()=>false),/Printing mode changed/)
  assert.equal(state.renders,1);assert.equal(state.printCalls.length,0)
  assert.equal(state.rpc.some(call=>['claim_order_print','begin_order_print'].includes(call.name)),false)
  await sendOrderToPrinter(request)
  assert.equal(state.printCalls.length,1)
})

test('a duplicate database print attempt explains recovery and cannot reach the print engine',async t=>{
  const {request,state}=await fixture(t)
  state.claimError={code:'23505',message:'duplicate key value violates unique constraint order_print_runs_run_key_key'}
  await assert.rejects(()=>sendOrderToPrinter(request),/original Windows queue.*recover unprinted pages/)
  assert.equal(state.printCalls.length,0)
})

test('existing receipts protect an already-printed order before accessing the print engine', async t => {
  const { runtime, request, state } = await fixture(t)
  const folder = path.join(runtime, 'print-receipts')
  await fs.mkdir(folder)
  const fingerprint = createHash('sha256').update(JSON.stringify([request.orderId, request.fileId, request.printerName, request.side, request.manualCopy, request.reverseBacks])).digest('hex')
  const receipt = { ...request, copies: 1, pages: [1, 2] }
  await fs.writeFile(path.join(folder, request.requestId + '.json'), JSON.stringify({ fingerprint, status: 'submitted', receipt }))
  assert.deepEqual(await sendOrderToPrinter({ ...request, requestId: randomUUID() }), receipt)
  assert.equal(state.printCalls.length, 0); assert.equal(state.auditEvents.length, 0)
  assert.equal(state.scans, 0); assert.equal(state.renders, 0)
})

test('a software output queue cannot start production or reach rendering and spooling',async t=>{
  const {request,state}=await fixture(t)
  state.printers=[{name:request.printerName,status:'idle',isVirtual:true}]
  await assert.rejects(()=>sendOrderToPrinter(request),/Select an available installed printer/)
  assert.equal(state.renders,0)
  assert.equal(state.printCalls.length,0)
  assert.equal(state.rpc.some(call=>['claim_order_print','begin_order_print'].includes(call.name)),false)
})

test('a deliberate reprint is sent once even when two tabs request it together', async t => {
  const { request, state } = await fixture(t)
  const original = await sendOrderToPrinter(request)
  const results = await Promise.allSettled([1, 2].map(() => sendOrderToPrinter({ ...request, requestId: randomUUID(), reprintOf: original.requestId })))
  const successful = results.filter(result => result.status === 'fulfilled')
  assert.ok(successful.length >= 1)
  const reprint = successful[0].value
  assert.deepEqual(await sendOrderToPrinter({ ...request, requestId: randomUUID(), reprintOf: original.requestId }), reprint)
  assert.equal(state.printCalls.length, 2); assert.equal(state.auditEvents.length, 2)
})

test('unverified online payments cannot reach printer discovery, rendering or the spooler',async t=>{
  const {request,state}=await fixture(t)
  state.payment={is_paid:false,payment_method:'gcash'}
  await assert.rejects(()=>sendOrderToPrinter(request),/Waiting for payment confirmation/)
  assert.equal(state.scans,0);assert.equal(state.renders,0);assert.equal(state.printCalls.length,0)
  state.payment={is_paid:true,payment_method:'gcash'}
  await sendOrderToPrinter(request)
  assert.equal(state.printCalls.length,1)
})

test('an unavailable payment record stops a new physical print',async t=>{
  const {request,state}=await fixture(t);state.paymentError={message:'Database unavailable'}
  await assert.rejects(()=>sendOrderToPrinter(request),/Could not verify/)
  assert.equal(state.printCalls.length,0);assert.equal(state.scans,0)
})

test('the order enters Printing before the engine starts and acceptance remains separate',async t=>{
  const {request,state}=await fixture(t);await sendOrderToPrinter(request)
  assert.ok(state.events.indexOf('claim_order_print')<state.events.indexOf('native-print'))
  assert.ok(state.events.indexOf('begin_order_print')>state.events.indexOf('claim_order_print'))
  assert.ok(state.events.indexOf('begin_order_print')<state.events.indexOf('native-print'))
  assert.ok(state.events.indexOf('accept_order_print')>state.events.indexOf('native-print'))
  assert.equal(state.events.includes('transition_queue_order'),false)
  assert.equal(state.rpc.find(row=>row.name==='claim_order_print').args.p_printer_capacity,1)
})

test('print claims pass the count of ready physical printers, excluding offline devices',async t=>{
  const {request,state}=await fixture(t)
  state.printers=[
    {name:'Test printer',status:'idle',supportsDuplex:true,supportsColor:true,paperSizes:[{kind:9,width:827,height:1169}]},
    {name:'Printer 2',status:'printing'},
    {name:'Printer 3',status:'warming_up'},
    {name:'Printer 4',status:'offline'},
  ]
  await sendOrderToPrinter(request)
  assert.equal(state.rpc.find(row=>row.name==='claim_order_print').args.p_printer_capacity,3)
})

test('unconfirmed output stays in production and cannot be resent automatically',async t=>{
  const {request,state}=await fixture(t);state.evidenceState='unknown'
  await assert.rejects(sendOrderToPrinter(request),/could not be confirmed/)
  assert.equal(state.events.includes('accept_order_print'),false)
  assert.equal(state.events.includes('begin_order_print'),true)
  await assert.rejects(sendOrderToPrinter({...request,requestId:randomUUID()}),/could not be confirmed/)
  assert.equal(state.printCalls.length,1)
})

test('older automatic-completion databases cannot start a new physical print',async t=>{
  const {request,state}=await fixture(t);state.workflowVersion=5
  await assert.rejects(sendOrderToPrinter(request),/workflow version 6/)
  assert.equal(state.printCalls.length,0);assert.equal(state.events.includes('claim_order_print'),false)
})

test('unavailable schema and offline printers stop before print submission',async t=>{
  const {request,state}=await fixture(t);state.contractError={message:'Migration absent'}
  await assert.rejects(sendOrderToPrinter(request),/Apply/);assert.equal(state.printCalls.length,0)
  state.contractError=null;state.printerStatus='offline'
  await assert.rejects(sendOrderToPrinter(request),/available/);assert.equal(state.printCalls.length,0)
})

test('missing completion-log permission allows engine submission and retains the spool PDF for a slow printer',async t=>{
  const {request,state}=await fixture(t);state.logging=false;state.logReadable=false;state.evidenceState='submitted'
  const receipt=await sendOrderToPrinter(request)
  assert.equal(state.printCalls.length,1);assert.ok(state.events.includes('submit_order_print'));assert.match(receipt.warning,/Mark as complete/)
  await fs.access(state.printCalls[0].args.at(-1))
  await sendOrderToPrinter(request);assert.equal(state.printCalls.length,1)
})

test('a deliberate reprint is blocked while the original job is still active in Windows',async t=>{
  const {request,state}=await fixture(t),original=await sendOrderToPrinter(request);state.previousState='printing'
  await assert.rejects(sendOrderToPrinter({...request,requestId:randomUUID(),reprintOf:original.requestId}),/still in Windows/)
  assert.equal(state.printCalls.length,1)
})
