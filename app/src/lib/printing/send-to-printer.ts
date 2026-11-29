import 'server-only'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { requireAdmin } from '@/lib/admin/require-admin'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { scanWindowsPrinters } from '@/lib/hardware/windows-printers'
import { isUuid } from '@/lib/utils/uuid'
import { getOrderPrintPdf } from './order-renderer'
import { buildPrintPlan, printerPaperKind, type PrintSide } from './print-plan'
import { readPrintReceipt, readPrintRunReceipt, submitPrintOnce } from './print-ledger'
import { prepareSpoolDocument } from './spool-document'
import { ticketIsHeld,orderHoldReason } from '@/lib/sop/workflow'
import { observeWindowsPrint, type PrintEvidence } from './windows-job-monitor'
import { canAttemptPrint } from './printer-readiness'
import { printEnginePath } from './print-setup'
import { isAutomaticPrinterReady } from './automatic-printer'
import { scheduledProductionGate, walkInProductionReservedHour } from '@/lib/queue/scheduled-production'

export interface PrintRequest { requestId: string; orderId: string; fileId: string; printerName: string; side?: PrintSide; manualCopy?: number; reverseBacks?: boolean; reprintOf?: string }
export interface PrintReceipt { requestId: string; orderId: string; fileId: string; printerName: string; pages: number[]; copies: number; paper: string; side: PrintSide; manualCopy: number; submittedAt: string; warning: string | null; evidence?: PrintEvidence }
export async function sendOrderToPrinter(input: PrintRequest): Promise<PrintReceipt> {
  const auth = await requireAdmin()
  if (!auth.ok) throw new Error(auth.error)
  return sendAuthorizedPrint(input, auth.userId)
}

// Server-only worker entry point. A browser cannot supply or impersonate this
// actor: the HTTP print endpoint calls only sendOrderToPrinter.
export async function sendAutomaticOrderToPrinter(input: PrintRequest, actorId: string, canDispatch: () => boolean) {
  const actor = await supabaseAdmin.from('profiles').select('role').eq('id', actorId).maybeSingle()
  if (actor.error || actor.data?.role !== 'admin') throw Error('Automatic printing requires an active administrator. Sign in to the shop dashboard with an administrator account.')
  return sendAuthorizedPrint(input, actorId, true, canDispatch)
}

async function sendAuthorizedPrint(input: PrintRequest, actorId: string, automatic = false, canDispatch = () => true): Promise<PrintReceipt> {
  if (!input || !isUuid(input.requestId) || !isUuid(input.orderId) || !isUuid(input.fileId)
    || typeof input.printerName !== 'string' || input.printerName.length > 256
    || !['all', 'front', 'back'].includes(input.side ?? 'all')
    || (input.reverseBacks !== undefined && typeof input.reverseBacks !== 'boolean')
    || (input.reprintOf !== undefined && !isUuid(input.reprintOf))) throw new Error('Invalid print request.')
  const folder = path.join(process.env.KIOSK_RUNTIME_PATH || path.join(process.env.KIOSK_LOCAL_PATH || 'C:\\KioskFiles', '.runtime'), 'print-receipts')
  const fingerprint = createHash('sha256').update(JSON.stringify([input.orderId, input.fileId, input.printerName, input.side ?? 'all', input.manualCopy ?? 1, input.reverseBacks ?? true])).digest('hex')
  const cached = await readPrintReceipt<PrintReceipt>(folder, input.requestId, fingerprint)
  if (cached) return cached
  const previousRun = await readPrintRunReceipt<PrintReceipt>(folder, fingerprint, input.reprintOf)
  if (previousRun) return previousRun
  const payment=await supabaseAdmin.from('orders').select('*').eq('id',input.orderId).maybeSingle()
  if(payment.error || !payment.data)throw new Error('Could not verify the order payment. Printing was stopped.')
  if(ticketIsHeld(payment.data))throw new Error(orderHoldReason(payment.data)!)
  if(['cancelled','failed','collected','completed','finishing'].includes(payment.data.status))throw new Error('This order is not in a printable stage.')
  const contract = await supabaseAdmin.rpc('print_workflow_version')
  if (contract.error || Number(contract.data) < 6) throw new Error('Apply this package\'s UPDATE DATABASE.sql (workflow version 6) before printing. It fixes the Printing lane and prevents premature completion. No file was sent.')
  const snapshot = await scanWindowsPrinters({ force: true, printerName: input.printerName })
  if (snapshot.spoolerRunning === false) throw new Error('The Windows print spooler is stopped. Run Fix Printer Setup.bat on this server, then refresh printers.')
  const printer = snapshot.printers.find(printer => printer.name === input.printerName)
  if (!printer || !canAttemptPrint(printer)) throw new Error('Select an available installed printer. Resolve its offline, paper, jam or paused status first.')
  if (automatic && !isAutomaticPrinterReady(printer)) throw new Error('The printer is no longer idle. Automatic printing will wait for an available printer.')
  if (!input.reprintOf && payment.data.status !== 'processing') {
    if (payment.data.service_options?.['Transaction Type'] === 'schedule') {
      const reason = await scheduledProductionGate()
      if (reason) throw new Error(reason)
      if (printer.status !== 'idle') throw new Error('Choose an idle compatible printer to start this scheduled order.')
    } else if (await walkInProductionReservedHour()) {
      throw new Error('The final hour before closing is reserved for scheduled production.')
    }
  }
  const printerCapacity = snapshot.printers.filter(canAttemptPrint).length
  const rendered = await getOrderPrintPdf(input.orderId, input.fileId)
  const document = await PDFDocument.load(rendered.pdf)
  const plan = buildPrintPlan(rendered.order.service_options, document.getPageCount(), printer.supportsDuplex, input.side, input.manualCopy, input.reverseBacks)
  const paperKind = printerPaperKind(plan.paper, printer.paperSizes ?? [])
  const settings = ['fit', plan.monochrome ? 'monochrome' : 'color', plan.twoSided && !plan.manualDuplex ? 'duplexlong' : 'simplex', 'paper=' + paperKind, '1x'].join(',')
  if (!plan.monochrome && printer.supportsColor === false) throw new Error('This printer cannot print color. Choose a color printer for this order.')
  const executable = await printEnginePath()
  const spool = await PDFDocument.load(await prepareSpoolDocument(rendered.pdf, plan.pages, plan.copies, plan.twoSided && !plan.manualDuplex))
  spool.setTitle('JNC-' + input.requestId)
  const spoolPdf = Buffer.from(await spool.save())
  await fs.mkdir(folder, { recursive: true })
  // Keep the immutable spool PDF available after acceptance: a slow print engine
  // may still be reading it when the first Windows queue entry appears.
  const prepared = path.join(folder, 'snapshots', input.requestId + '.pdf')
  const receipt: PrintReceipt = { requestId: input.requestId, orderId: input.orderId, fileId: input.fileId, printerName: printer.name,
    pages: plan.pages, copies: plan.copies, paper: plan.paper, side: plan.side, manualCopy: plan.manualCopy, submittedAt: new Date().toISOString(), warning: printer.paperSizes?.length ? null : 'This driver did not report paper sizes. The standard Windows ' + plan.paper + ' size was requested; check the loaded paper.' }
  const auditEvent = { id: input.requestId, event_type: 'print_submitted', entity_type: 'order_file', entity_id: input.fileId,
    actor_id: actorId, actor_role: 'admin', metadata: { ...receipt, automatic, settings, source: rendered.source,monochrome:plan.monochrome,spoolDuplex:plan.twoSided&&!plan.manualDuplex,spoolSnapshotName:input.requestId+'.pdf',spoolSha256:createHash('sha256').update(spoolPdf).digest('hex'), pdfSha256: createHash('sha256').update(rendered.pdf).digest('hex') } }
  if (input.reprintOf) {
    const adopted = await supabaseAdmin.rpc('adopt_legacy_print', { p_request_id: input.reprintOf, p_actor_id: actorId })
    if (adopted.error) throw new Error(adopted.error.message)
    const previous = await supabaseAdmin.from('order_print_runs').select('*').eq('id', input.reprintOf).maybeSingle()
    if (previous.error || !previous.data) throw new Error('The previous print run could not be verified.')
    const observed = await observeWindowsPrint({ requestId: previous.data.id, printerName: previous.data.printer_name, since: previous.data.created_at, jobId: previous.data.evidence?.jobId })
    if (['accepted', 'printing', 'failed'].includes(observed.state)) throw new Error('The previous job is still in Windows. Resolve or cancel it before reprinting.')
  }
  // The reservation validates dispatch/capacity while the order stays in Confirm Print.
  // Rendering and driver discovery can take time. Recheck the saved mode before
  // reserving a new job; jobs already reserved/submitted finish normally.
  if (automatic && !canDispatch()) throw new Error('Printing mode changed. This file was not sent; review it using the current printing controls.')
  const runKey = createHash('sha256').update(JSON.stringify([input.orderId, input.fileId, plan.side, plan.manualCopy, input.reprintOf ?? null])).digest('hex')
  const claim = await supabaseAdmin.rpc('claim_order_print', { p_request_id: input.requestId, p_order_id: input.orderId, p_file_id: input.fileId,
    p_printer: printer.name, p_run_key: runKey, p_actor_id: actorId, p_side: plan.side, p_manual_copy: plan.manualCopy, p_reprint_of: input.reprintOf ?? null,
    ...(Number(contract.data) >= 2 ? { p_printer_capacity: printerCapacity } : {}) })
  if (claim.error) throw new Error(claim.error.code === '23505'
    ? 'This file already has a print attempt. Check its original Windows queue and use Nothing printed / printer jam to recover unprinted pages before sending it again.' : /first eligible order/.test(claim.error.message)
    ? 'The database still enforces the old dispatch order. Run this package\'s UPDATE DATABASE.sql (workflow version 5), then print your selected order. This file has not been sent.' : /All ready printer slots are occupied/.test(claim.error.message)
    ? 'An older database printer-slot check is blocking this idle queue. Run the included UPDATE DATABASE.sql (workflow version 4), then retry. This file has not been sent.' : claim.error.message)
    const result = await submitPrintOnce(folder, input.requestId, fingerprint, async () => {
      await fs.mkdir(path.join(folder,'snapshots'),{recursive:true})
      const snapshotFile=await fs.open(prepared,'wx')
      try{await snapshotFile.writeFile(spoolPdf);await snapshotFile.sync()}finally{await snapshotFile.close()}
      const started = await supabaseAdmin.rpc('begin_order_print', { p_request_id: input.requestId, p_actor_id: actorId, p_server_name: snapshot.computerName ?? null })
      if (started.error) throw new Error('The print start could not be recorded. ' + started.error.message)
      const evidence = await observeWindowsPrint({ requestId: input.requestId, printerName: printer.name, since: receipt.submittedAt, engine: executable, documentPath: prepared, settings })
      if (snapshot.computerName) evidence.serverName = snapshot.computerName
      if (evidence.state !== 'submitted' && (!evidence.jobId || !['accepted', 'printing', 'completed'].includes(evidence.state))) throw new Error(evidence.error ?? 'Windows did not confirm acceptance of this document.')
      receipt.evidence = evidence
      receipt.warning = [receipt.warning, 'Keep this order in Printing until every file and copy is physically finished. Inspect the output, then click Mark as complete.'].filter(Boolean).join(' ')
      Object.assign(auditEvent.metadata, { evidence })
    }, receipt, auditEvent, input.reprintOf)
    if (result.requestId !== input.requestId) return result
    const acceptance = await supabaseAdmin.rpc(result.evidence?.state === 'submitted' ? 'submit_order_print' : 'accept_order_print', { p_request_id: input.requestId, p_evidence: result.evidence })
    if (acceptance.error) result.warning = result.evidence?.state === 'submitted' && Number(contract.data) < 3 ? 'The file was sent. Apply 20261028090000_staff_print_completion.sql to record Print is done. Do not resend this job.' : 'The file was sent. Order synchronization is pending and will retry automatically. Do not resend it.'
    else if (result.evidence?.state === 'completed') await supabaseAdmin.rpc('observe_order_print', { p_request_id: input.requestId, p_state: 'completed', p_evidence: result.evidence, p_error: null })
    // A database outage after successful submission must never trigger a second physical print.
    try {
      const audit = await supabaseAdmin.from('audit_log').upsert(auditEvent, { onConflict: 'id', ignoreDuplicates: true })
      if (audit.error) throw new Error('History unavailable')
      await fs.writeFile(path.join(folder, input.requestId + '.json'), JSON.stringify({ fingerprint, reprintOf: input.reprintOf ?? null, status: 'submitted', receipt: result, auditEvent, auditSynced: true }))
    } catch {
      result.warning = 'The file was submitted to Windows. Database print history is pending; automatic sync will retry. A local receipt is kept.'
      await fs.writeFile(path.join(folder, input.requestId + '.json'), JSON.stringify({ fingerprint, reprintOf: input.reprintOf ?? null, status: 'submitted', receipt: result, auditEvent, auditSynced: false })).catch(() => {})
    }
    return result
}
