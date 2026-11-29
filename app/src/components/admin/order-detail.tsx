'use client'
import Link from 'next/link'
import {SopOrderChecks} from './sop-order-checks'
import {PrintRecovery} from './print-recovery'
import {ticketIsHeld,orderHoldReason} from '@/lib/sop/workflow'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, Printer, FileText, UserRound, CalendarDays, Mail, CheckCircle2 } from 'lucide-react'
import { getAdminOrderDetailAction } from '@/lib/admin/read-client'
import { getWindowsPrintJobsAction } from '@/lib/admin/read-client'
import { customerLabel, money, timestamp, printSetting } from '@/lib/admin/display'
import { buildPrintPlan, type PrintSide } from '@/lib/printing/print-plan'
import type { PrintReceipt } from '@/lib/printing/send-to-printer'
import { DocumentPreview } from '@/components/preview/document-preview'
import DataStatus from './data-status'
import { useAdminData } from './use-admin-data'
import { useAdminPrinters } from './use-admin-printers'
import { verifyOrderPaymentAction } from '@/lib/actions/order-payment'
import { CompletePrintButton, type PrintCompletion } from './complete-print-button'
import { canAttemptPrint } from '@/lib/printing/printer-readiness'
import { otherPrintQueue } from '@/lib/printing/manual-print-state'
import { ReopenPrintButton } from './reopen-print-button'
import { announceOrdersChanged } from '@/lib/admin/order-events'
import { PrintSetupCheck } from './print-setup-check'

export function AdminOrderDetail({ orderId, completedOnly = false, staffAssisted = false }: { orderId: string; completedOnly?: boolean; staffAssisted?: boolean }) {
  const load = useCallback(() => getAdminOrderDetailAction(orderId), [orderId])
  const state = useAdminData(load,5000)
  const [selectedId, setSelectedId] = useState('')
  const [printerName, setPrinterName] = useState('')
  const [preview, setPreview] = useState<File | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [pages, setPages] = useState(0)
  const [reviewed, setReviewed] = useState(false)
  const [manualCopy, setManualCopy] = useState(1)
  const [reloaded, setReloaded] = useState(false)
  const [reverseBacks, setReverseBacks] = useState(true)
  const [busy, setBusy] = useState(false)
  const [printError, setPrintError] = useState<string | null>(null)
  const [paymentBusy,setPaymentBusy] = useState(false)
  const [paymentError,setPaymentError] = useState<string|null>(null)
  const [paymentReviewed,setPaymentReviewed] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [receipt, setReceipt] = useState<PrintReceipt | null>(null)
  const [reprints, setReprints] = useState<Partial<Record<PrintSide, string>>>({})
  const [unconfirmedRequest, setUnconfirmedRequest] = useState<{ side: PrintSide; requestId: string } | null>(null)
  const [completion, setCompletion] = useState<(PrintCompletion & {orderId: string}) | null>(null)
  const printInFlight = useRef(false)
  const data = state.data && completion?.orderId === orderId && !['completed','collected'].includes(state.data.order.status) ? { ...state.data, order: { ...state.data.order, status: completion.status, completed_at: completion.completedAt } } : state.data
  const manualMode = data?.automaticPrinting?.mode === 'manual'
  const manualPrinting = staffAssisted || manualMode
  const printers = useAdminPrinters(manualPrinting)
  const done = !!data && ['completed','collected'].includes(data.order.status)
  const paymentHeld = !!data && ticketIsHeld(data.order)
  const file = data?.files.find(file => file.id === selectedId) ?? data?.files[0]
  const selectedPrinter = printers.data?.printers.find(printer => printer.name === printerName)
  const actualPrinter = manualPrinting ? `${selectedPrinter?.name ?? ''}` : ''
  const options = JSON.stringify(data?.order.service_options ?? {})
  const manualDuplex = data && ['yes', 'true'].includes(String(data.order.service_options['Back to back']).toLowerCase()) && selectedPrinter?.supportsDuplex !== true
  const copies = Number(data?.order.service_options.Copies ?? 1)
  const jobsAction = useCallback(() => actualPrinter ? getWindowsPrintJobsAction(actualPrinter) : Promise.resolve({ ok: true as const, data: [] }), [actualPrinter])
  const jobs = useAdminData(jobsAction, 10000)
  const fileUrl = file ? '/api/admin/orders/' + orderId + '/files/' + file.id : ''

  useEffect(() => {
    setReviewed(false); setReloaded(false); setReceipt(null); setReprints({}); setUnconfirmedRequest(null); setUncertain(false)
  }, [file?.id, actualPrinter, manualCopy, options])
  useEffect(() => {
    if (!fileUrl || !file) return
    const controller = new AbortController()
    setPreview(null); setPages(0); setReviewed(false); setPreviewError(null); setPreviewLoading(true)
    void (async () => {
      try {
        const response = await fetch(fileUrl + '?preview=pdf', { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) { const result = await response.json(); throw new Error(result.error ?? 'The file preview is unavailable.') }
        const blob = await response.blob()
        if (!controller.signal.aborted) setPreview(new File([blob], file.file_name.replace(/\.[^.]+$/, '') + '-print.pdf', { type: 'application/pdf' }))
      } catch (error) { if (!controller.signal.aborted) setPreviewError(error instanceof Error ? error.message : 'Could not load the file.') }
      finally { if (!controller.signal.aborted) setPreviewLoading(false) }
    })()
    return () => controller.abort()
  // Order options are included so paper changes refresh image/text PDF layout.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileUrl, file?.file_name, file?.file_size, file?.availability, options, previewAttempt])

  const savedReceipt = (side: PrintSide): PrintReceipt | null => {
    const previous = data?.printHistory.find(row => row.metadata.fileId === file?.id && row.metadata.printerName === actualPrinter
      && row.metadata.side === side && (side === 'all' || row.metadata.manualCopy === manualCopy))
    const metadata = previous?.metadata
    if (!metadata || !Array.isArray(metadata.pages) || typeof metadata.paper !== 'string' || typeof metadata.copies !== 'number') return null
    return { ...metadata, requestId: String(metadata.requestId ?? previous.id) } as unknown as PrintReceipt
  }
  const sideReceipt = (side: PrintSide) => receipt?.side === side ? receipt : reprints[side] ? null : savedReceipt(side)
  const otherQueueAttempt = (side: PrintSide) => otherPrintQueue({fileId:file?.id,printerName:actualPrinter,side,manualCopy,reprintOf:reprints[side],runs:data?.printRuns ?? [],history:data?.printHistory ?? []})
  const originalQueue = manualDuplex ? otherQueueAttempt('front') ?? otherQueueAttempt('back') : otherQueueAttempt('all')
  const displayedReceipt = receipt ?? (manualDuplex ? sideReceipt('back') ?? sideReceipt('front') : sideReceipt('all'))
  const intent = (side: PrintSide) => JSON.stringify([orderId, file?.id, actualPrinter, side, manualCopy, reverseBacks, options, reprints[side] ?? null])
  const storageKey = (side: PrintSide) => 'admin-print-request:' + intent(side)
  const submit = async (side: PrintSide) => {
    if (!data || !file || !selectedPrinter || !reviewed || !pages || paymentHeld || printInFlight.current || sideReceipt(side)) return
    if (otherQueueAttempt(side)) { setPrintError('This file already has a print attempt on another queue. Review the original job in Nothing printed / printer jam before sending it again.'); return }
    setPrintError(null)
    try { buildPrintPlan(data.order.service_options, pages, selectedPrinter.supportsDuplex, side, manualCopy, reverseBacks) }
    catch (error) { setPrintError(error instanceof Error ? error.message : 'Invalid print settings.'); return }
    printInFlight.current = true; setBusy(true)
    try {
      const key = storageKey(side)
      let requestId = sessionStorage.getItem(key)
      if (!requestId) { requestId = crypto.randomUUID(); sessionStorage.setItem(key, requestId) }
      const response = await fetch('/api/admin/print', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, orderId, fileId: file.id, printerName: actualPrinter, side, manualCopy, reverseBacks, reprintOf: reprints[side] }) })
      const result = await response.json()
      if (!response.ok) {
        setUncertain(result.code === 'PRINT_UNCONFIRMED')
        if (result.code === 'PRINT_UNCONFIRMED') setUnconfirmedRequest({ side, requestId: result.requestId ?? requestId })
        if (result.code === 'INVALID_PRINT') sessionStorage.removeItem(key)
        throw new Error(result.error ?? 'Print submission could not be confirmed.')
      }
      setReceipt(result.receipt); setUncertain(false); setUnconfirmedRequest(null); setReloaded(false)
      announceOrdersChanged()
      await Promise.all([state.refresh(), jobs.refresh()])
    } catch (error) {
      setPrintError(error instanceof Error ? error.message : 'The response was interrupted. Retry uses the same request and will not duplicate a confirmed submission.')
    } finally { setBusy(false); printInFlight.current = false }
  }
  const allowNewRequest = () => {
    const next: Partial<Record<PrintSide, string>> = {}
    for (const side of ['all', 'front', 'back'] as const) {
      const previous = sideReceipt(side) ?? savedReceipt(side)
      if (previous) next[side] = previous.requestId
    }
    if (unconfirmedRequest) next[unconfirmedRequest.side] = unconfirmedRequest.requestId
    setReprints(next)
    setUnconfirmedRequest(null)
    setReceipt(null); setPrintError(null); setUncertain(false); setReviewed(false); setReloaded(false)
  }
  const frontSubmitted = !!sideReceipt('front')
  const blocked = busy || paymentBusy || paymentHeld || !!data&&(['cancelled','failed','completed','collected','finishing'].includes(data.order.status) || !!data.workflowError) || !reviewed || !preview || !pages || !selectedPrinter || !!selectedPrinter && !canAttemptPrint(selectedPrinter) || printers.data?.spoolerRunning === false || !!previewError || uncertain || !!originalQueue
  if (!data) return <div className="admin-page"><Link href="/admin/orders">Back to orders</Link><DataStatus {...state} /></div>
  if (completedOnly && !done) return <div className="admin-page"><h1>Order still in production</h1><p>This order has not been marked complete. Check its printing status and inspect the output first.</p><Link className="button button-primary" href={'/admin/orders/'+orderId+'#print-status'}>Open Printing lane order</Link></div>
  const closed = ['cancelled','failed'].includes(data.order.status)
  const statusLabel = ({pending:'Awaiting confirmation',queued:'In queue',processing:'Printing',finishing:'Finishing',completed:'Ready for pickup',collected:'Collected',cancelled:'Cancelled',failed:'Needs attention'})[data.order.status]
  const scheduled = data.order.service_options['Transaction Type']==='schedule'
  const queueHref = scheduled?'/admin/scheduled':'/admin/walk-ins'
  return <div className="admin-page order-detail-page">
    <div className="detail-toolbar"><Link href="/admin/orders" className="order-back-link"><ArrowLeft size={16} />All orders</Link><DataStatus {...state}/></div>
    <div className="order-detail-heading detail-hero"><div><p className="detail-eyebrow">{data.service?.name ?? 'Print request'} · {data.order.source==='online'?'Online order':'Counter order'}</p><h1>{data.order.order_number}</h1><div className="detail-hero-badges"><span className="detail-status" data-status={data.order.status}>{statusLabel}</span><span className="detail-payment-badge" data-paid={data.order.is_paid}>{data.order.is_paid?'Payment approved':'Unpaid'}</span><span>Queue #{data.queue?.queue_number ?? '—'}</span></div></div>
      <div className="detail-total"><span>Order total</span><strong>{money(data.order.total_price)}</strong><Link href={queueHref}>Open {scheduled?'scheduled':'walk-in'} queue →</Link></div></div>
    <section className="order-detail-summary detail-overview">
      <div className="detail-contact"><h2><UserRound size={18}/>Customer</h2><strong>{customerLabel(data.order)}</strong>{data.order.customer_email&&<a href={'mailto:'+data.order.customer_email}>{data.order.customer_email}</a>}{data.order.customer_phone&&<a href={'tel:'+data.order.customer_phone}>{data.order.customer_phone}</a>}<small>Received {timestamp(data.order.created_at)}</small></div>
      <div className="detail-specification-list"><h2><FileText size={18}/>Print specifications</h2><dl>{Object.entries(data.order.service_options ?? {}).filter(([name, value]) => !['Pickup At','Pickup Date','Pickup Time','Transaction Type'].includes(name)&&['string', 'number', 'boolean'].includes(typeof value)).map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{value==='B&W'?'Black & white':printSetting(value, name)}</dd></div>)}</dl></div>
      <div className="detail-pickup"><h2><CalendarDays size={18}/>Collection</h2><strong>{scheduled?'Scheduled pickup':'Walk-in collection'}</strong>{scheduled&&<p>{timestamp(String(data.order.service_options['Pickup At']??''))}</p>}<Link href={queueHref}>Manage queue status →</Link></div>
      {(data.payment?.notes || !data.payment && data.order.customer_notes) && <p>Customer notes: {data.payment?.notes ?? data.order.customer_notes}</p>}
    </section>
    {done && <section id="completed-order" className="order-print-receipt detail-completed-order" role="status"><h2><CheckCircle2 size={22}/>Order marked done</h2><p>{data.order.status==='collected'?'Collected and archived.':'Printing is complete. Ready for pickup.'}</p>{data.order.completed_at&&<p>Completed {timestamp(data.order.completed_at)}</p>}<p>Saved files and print history remain available below.</p>{data.order.status==='completed'&&<><Link className="button button-primary" href="/admin/collection">Record customer collection</Link><ReopenPrintButton orderId={orderId}/></>}</section>}
    <div className="detail-workspace"><aside className="detail-review-column">
    {data.payment && <section id="payment-review" className="order-detail-summary" aria-label="Recorded payment">
      <h2><CheckCircle2 size={20}/>Payment confirmation</h2>
      {paymentHeld&&!closed && <div className="admin-payment-hold"><strong>{orderHoldReason(data.order)}</strong><p>Confirm the payment was received. The ticket stays on hold until payment and any student checks are approved.</p></div>}
      {closed&&<p className="detail-closed-notice">This request is {data.order.status}. Payment approval and ticket release are closed.</p>}
      <p>Method: <strong>{data.payment.method==='cash'?'Counter payment':data.payment.method==='gcash'?'GCash':'Maya'}</strong> · {data.order.is_paid?'Verified and paid':closed?'Unpaid':data.payment.method==='cash'?'Awaiting collection':'Awaiting staff verification'}</p>
      {data.payment.reference && <p>Reference: <strong>{data.payment.reference}</strong></p>}
      {data.payment.receiptPath && <p className="my-3"><a href={'/api/admin/orders/'+orderId+'/payment-proof'} target="_blank" rel="noopener noreferrer" className="underline">View uploaded receipt: {data.payment.receiptName}</a></p>}
      {data.order.is_paid && data.payment.verifiedAt && <p>Approved {timestamp(data.payment.verifiedAt)}. {paymentHeld?'The ticket is waiting for the remaining verification checks.':'The customer can view the released ticket.'}</p>}
      {!data.order.is_paid && !['cancelled','failed'].includes(data.order.status) && <><label className="flex items-start gap-2 text-sm my-4"><input type="checkbox" checked={paymentReviewed} onChange={e=>setPaymentReviewed(e.target.checked)} disabled={paymentBusy || busy}/><span>{data.payment.method==='cash'?'I have collected the cash payment.':`I checked the receipt and reference, and confirmed that ${money(data.order.total_price)} was received in the shop wallet.`}</span></label><button type="button" className="order-primary-button" disabled={!paymentReviewed || paymentBusy || busy} onClick={async()=>{setPaymentBusy(true);setPaymentError(null);try{const result=await verifyOrderPaymentAction(orderId);if(!result.ok)setPaymentError(result.error);else{setPaymentReviewed(false);await state.refresh()}}catch{setPaymentError('Payment could not be confirmed. Please retry.')}finally{setPaymentBusy(false)}}}>{paymentBusy?'Approving…':data.payment.method==='cash'?'Confirm cash received':'Approve payment & release ticket'}</button></>}
      {paymentError && <p role="alert" className="text-red-700">{paymentError}</p>}
      {data.order.source==='online'&&data.order.customer_email&&<div className="detail-email-status"><Mail size={18}/><div><strong>Ticket email</strong><p>{data.ticketEmail?.status==='sent'?'Sent to '+data.order.customer_email:closed||data.order.status==='collected'?'No ticket email is pending for this closed order.':data.ticketEmail?.status==='review'?data.ticketEmail.error:!data.emailConfigured?'Sender setup pending. The ticket email will wait safely.':data.ticketEmail?.status==='failed'?data.ticketEmail.error:data.ticketEmail?.status==='sending'?'Sending to '+data.order.customer_email:data.ticketEmail?.status==='queued'?'Queued for '+data.order.customer_email:'The ticket and pickup QR are emailed when the ticket is released. Cash at pickup does not require payment approval.'}</p></div></div>}
    </section>}
    {!done&&!closed&&<><SopOrderChecks order={data.order} names={data.files.map(f=>f.file_name)} refresh={state.refresh} verifiedOperations={data.finishingChecks.map(check=>check.operation)} serviceSlug={data.service?.slug}/>
    {manualPrinting&&<PrintRecovery orderId={orderId} history={data.printHistory} refresh={state.refresh}/>}</>}
    </aside>
    <div className="order-review-grid">
      <section className="order-file-preview" id="print-preview">
        <h2><FileText size={21}/>{done?'Completed order files':'Order files & print preview'}</h2><p className="detail-preview-help">{done?'View or download the documents saved for this completed order.':'Review the saved document exactly as it will be sent to the printer.'}</p>
        {!data.files.length && <p>This order has no attached files.</p>}
        <div className="order-file-list">{data.files.map(item => <button key={item.id} type="button" disabled={busy} aria-pressed={file?.id === item.id} onClick={() => setSelectedId(item.id)}>
          <strong>{item.file_name}</strong><span>{(item.file_size / 1024).toFixed(1)} KB · {({ local: 'On this PC', cloud: 'Available in cloud', missing: 'Original file missing', unknown: 'Availability could not be checked' })[item.availability]}</span>
        </button>)}</div>
        {file && <div className="order-downloads"><a href={fileUrl} download><Download size={15} />Download saved file</a><a href={fileUrl + '?preview=pdf'} download><Download size={15} />Download print PDF</a></div>}
        {previewLoading && <p role="status">Preparing the actual document pages…</p>}
        {previewError && <div className="order-error" role="alert"><p>{previewError}</p><button type="button" className="order-secondary-button" onClick={() => setPreviewAttempt(attempt => attempt + 1)}>Retry preview</button></div>}
        {preview && <div className="detail-paper-stage"><DocumentPreview file={preview} width={760} height={850} paperSize={String(data.order.service_options['Paper Size'] ?? 'A4')} grayscale={/b&w|black|monochrome/i.test(String(data.order.service_options['Print Color'] ?? data.order.service_options['Color Mode'] ?? 'B&W'))} onPageCount={setPages} /></div>}
      </section>
      <section className="order-print-controls" id="print-status">
        <h2>{done?<CheckCircle2 size={18}/>:<Printer size={18} />}{done?'Completed order':manualMode?'Manual printing':staffAssisted?'Staff-assisted printing':data.printRuns.length?'Printing status & completion':'Automatic printing'}</h2>
        {!paymentHeld && ['pending','queued','processing','finishing'].includes(data.order.status) && (data.printRuns.length > 0 || data.printHistory.length > 0) && <CompletePrintButton orderId={orderId} onCompleted={async saved=>{setCompletion({...saved,orderId});setPrintError(null);setUncertain(false);await state.refresh()}} disabled={busy || paymentBusy} />}
        {data.workflowError && <p className="order-error" role="alert">{data.workflowError}</p>}
        {data.printRuns.map(run => <div className="order-print-receipt" key={run.id}><strong>{run.printer_name} · {done?'Saved Windows status: '+run.status:run.evidence?.state === 'submitted' ? 'Sent to printer · output check required' : run.status === 'accepted' ? 'Job submitted' : run.status === 'completed' ? 'Windows queue finished · physical output not yet confirmed' : run.status==='submitting'?'Sending to printer':run.status}</strong><p>Windows job {run.evidence?.jobId ?? 'not reported by driver'} · {timestamp(run.completed_at ?? run.accepted_at)}</p>{run.error && (done?<details><summary>Original Windows monitoring log</summary><p>{run.error}</p></details>:<p role="alert">{run.error}</p>)}
          {manualPrinting&&!done&&!closed&&run.file_id===file?.id && run.printer_name===actualPrinter && ['unknown','failed','cancelled'].includes(run.status) && <button type="button" className="order-secondary-button" disabled={busy} onClick={()=>{setReprints({[run.side as PrintSide]:run.id});setUncertain(false);setReviewed(false);setReceipt(null);setPrintError(null);setUnconfirmedRequest(null)}}>I inspected the queue and sheets · prepare a reviewed reprint</button>}
        </div>)}
        {!done&&!!data.printRuns.length && <p>This order stays in the Printing lane until staff inspect every ordered page, copy and finishing task. Then click Mark as complete above to move it to Ready for pickup.</p>}
        {!done&&!closed&&<>
        {closed?<p className="detail-closed-notice">Printing is unavailable for this closed request.</p>:paymentHeld&&<p className="admin-payment-hold">Printing is on hold. {orderHoldReason(data.order)}.</p>}
        {!manualPrinting?<div className="order-automatic-status" role="status">
          <p>The system chooses an available compatible printer and sends released files automatically. No printer selection or print confirmation is needed.</p>
          {data.automaticPrinting?.enabled===false&&<p className="admin-payment-hold">Automatic printing is initializing on this server. Keep the dashboard running while it connects.</p>}
          {data.automaticPrinting?.computerName&&<p className="helper-note">Print server: <strong>{data.automaticPrinting.computerName}</strong></p>}
          {data.automaticPrinting?.activity&&<p>{data.automaticPrinting.activity.items.find(item=>item.orderNumber===data.order.order_number)?.message ?? data.automaticPrinting.activity.message}</p>}
          <div className="order-file-status-list">{data.files.map(item=>{
            const runs=data.printRuns.filter(run=>run.file_id===item.id)
            const latest=runs[runs.length-1]
            const historic=data.printHistory.find(row=>row.metadata.fileId===item.id)
            const label=latest ? latest.status==='submitting'?'Sending to assigned printer':latest.status==='accepted'?'Submitted to assigned printer':latest.status==='printing'?'Printing':latest.status==='completed'?'Windows queue finished · check the physical output':latest.status==='unknown'?'Output check needed · Windows status is unverified':'Staff review needed · '+latest.status
              :historic?'Previous submission recorded · inspect the output':paymentHeld?'Waiting for payment or student approval':data.automaticPrinting?.enabled===false?'Waiting for automatic printing to initialize':'Waiting for an available compatible printer'
            return <div className="order-print-receipt" key={item.id}><strong>{item.file_name}</strong><p>{label}</p>{latest&&<p>Assigned printer: {latest.printer_name}</p>}{!latest&&historic&&<p>Assigned printer: {String(historic.metadata.printerName??'See submission history')}</p>}</div>
          })}</div>
          <p className="helper-note">Busy printers are checked again automatically. If a previous attempt is uncertain, inspect its queue and sheets before using recovery.</p>
          <Link className="order-secondary-button" href={'/admin/orders/'+orderId+'/manual-print'}>Staff-assisted printing & recovery</Link>
        </div>:<>
        {manualMode ? <p>Manual printing is enabled in <Link href="/admin/settings">Settings</Link>. Choose a printer and review each file before confirming.</p> : <p><Link href={'/admin/orders/'+orderId+'#print-status'}>Back to automatic print status</Link></p>}
        <p>Review every page and the saved specifications. Pages are fitted to the selected paper.</p>
        <dl className="text-sm mb-4 space-y-2">{Object.entries({ 'Paper Size': 'A4', 'Print Color': 'B&W', 'Back to back': 'No', 'Pages to print': 'All', Copies: 1 }).map(([name, fallback]) => {
          const value = data.order.service_options[name] ?? (name === 'Print Color' ? data.order.service_options['Color Mode'] : undefined)
          return <div key={name} className="flex flex-wrap gap-x-2"><dt>{name}:</dt><dd className="font-semibold">{String(value ?? fallback)}{value === undefined && <span className="font-normal text-gray-500"> · printing default; customer choice not recorded</span>}</dd></div>
        })}</dl>
        <DataStatus {...printers} />
        {printers.data&&<p className="helper-note">Print server: <strong>{printers.data.computerName}</strong>. This PC sends the document to its installed Windows printer queue.</p>}
        <PrintSetupCheck printerName={actualPrinter||undefined}/>
        {printers.data?.spoolerRunning === false && <p className="order-error" role="alert">The Windows print spooler is stopped. Run Fix Printer Setup.bat on the shop server, then refresh printers.</p>}
        <label className="order-control">Printer<select value={actualPrinter} disabled={busy} onChange={event => setPrinterName(event.target.value)}><option value="">Choose a printer</option>
          {printers.data?.printers.map(printer => <option key={printer.name} value={printer.name} disabled={!canAttemptPrint(printer)}>{printer.name} · {printer.status==='idle'?'Windows queue idle':printer.status==='unknown'?'readiness unverified':printer.status}</option>)}</select></label>
        {!selectedPrinter && <p role="status">Select the printer connected to this PC. Manual mode does not choose a queue for you.</p>}
        {!printers.data?.printers.length && !printers.loading && <p>No physical printer was found on this PC.</p>}
        {selectedPrinter && <p>{selectedPrinter.supportsColor === true ? 'Color supported' : selectedPrinter.supportsColor === false ? 'Black & white printer' : 'Color support not reported yet'} · {selectedPrinter.supportsDuplex === true ? 'Automatic two-sided printing' : selectedPrinter.supportsDuplex === false ? 'Manual two-sided printing' : 'Two-sided support not reported yet'}</p>}
        {selectedPrinter && <p className="helper-note">Connection: {selectedPrinter.portName || 'Not reported'} · Driver: {selectedPrinter.driverName || 'Not reported'}. Similar printer names can use different USB or network connections.</p>}
        {originalQueue && <div className="order-error" role="alert"><p>This file was already sent to <strong>{originalQueue}</strong>. Selecting another printer does not move that Windows job.</p><a href="#print-recovery" onClick={() => { const panel=document.getElementById('print-recovery'); if(panel instanceof HTMLDetailsElement)panel.open=true }}>Review original job & recover unprinted pages</a></div>}
        {printers.data?.refreshing && <p className="helper-note">Updating printer details in the background. The selected printer is checked again before sending.</p>}
        {selectedPrinter && <p className="helper-note">Windows queue status is reported by the driver. Check that the printer is connected and loaded with paper before confirming.{selectedPrinter.status==='unknown'?' Readiness is unverified; you can attempt printing to this installed queue.':''}{selectedPrinter.issues.length?' Driver reports: '+selectedPrinter.issues.join('; '):''}</p>}
        <label className="order-check"><input type="checkbox" checked={reviewed} disabled={!pages || busy} onChange={event => setReviewed(event.target.checked)} />I checked this file’s pages, paper size, color, sides and copies.</label>
        {!displayedReceipt && !reviewed && !previewLoading && !previewError && pages > 0 && <p>Check the box above to enable printing.</p>}
        {manualDuplex ? <div className="manual-duplex">
          <h3>Manual back-to-back printing</h3><p>Print one copy at a time. Wait for the fronts to finish, then reload them using your printer’s feed direction. For an odd page count, set aside the last front sheet before printing backs.</p>
          <label className="order-control">Copy number<input type="number" min="1" max={Math.max(1, copies)} value={manualCopy} disabled={busy} onChange={event => setManualCopy(Number(event.target.value))} /></label>
          <p>{copies} ordered {copies === 1 ? 'copy' : 'copies'}</p>
          <button className="order-primary-button" disabled={blocked || !!sideReceipt('front') || !!sideReceipt('back')} onClick={() => void submit('front')}>1. Print front sides</button>
          <label className="order-check"><input type="checkbox" checked={reloaded} disabled={busy || !frontSubmitted} onChange={event => setReloaded(event.target.checked)} />The front sides finished and I reloaded the sheets.</label>
          <label className="order-check"><input type="checkbox" checked={reverseBacks} disabled={busy} onChange={event => setReverseBacks(event.target.checked)} />Print back pages in reverse order (change to suit the feed direction).</label>
          <button className="order-primary-button" disabled={blocked || !reloaded || !frontSubmitted || !!sideReceipt('back')} onClick={() => void submit('back')}>2. Print back sides</button>
        </div> : <button className="order-primary-button" disabled={blocked || !!sideReceipt('all')} onClick={() => void submit('all')}>Confirm Print · selected file · {copies} {copies === 1 ? 'copy' : 'copies'}</button>}
        {busy && <p role="status">Submitting this file to Windows printing…</p>}
        {printError && <p className="order-error" role="alert">{printError}</p>}
        {displayedReceipt && <div className="order-print-receipt" role="status"><strong>Sent to Windows queue: {displayedReceipt.printerName}</strong><p>Pages {displayedReceipt.pages.join(', ')} · {displayedReceipt.paper} · {displayedReceipt.copies} {displayedReceipt.copies === 1 ? 'copy' : 'copies'}{displayedReceipt.side !== 'all' && ' · ' + displayedReceipt.side + ' sides'}</p><p>{timestamp(displayedReceipt.submittedAt)}. Windows accepted the request; check that paper actually prints. Refreshing this page will not send another print.</p><p>If nothing prints, open <a href="#print-recovery" onClick={() => { const panel=document.getElementById('print-recovery'); if(panel instanceof HTMLDetailsElement)panel.open=true }}>Nothing printed / printer jam</a> to inspect the original job and recover unprinted pages.</p>{displayedReceipt.warning && <p>{displayedReceipt.warning}</p>}</div>}
        {(displayedReceipt || uncertain) && <button className="order-secondary-button" disabled={busy} onClick={allowNewRequest}>{uncertain ? 'I checked the queue and sheets · prepare a new request' : 'Prepare another print of this file'}</button>}
        <h3>Windows printer queue</h3><DataStatus {...jobs} />
        {jobs.data?.map(job => <div className="windows-print-job" key={job.id}><strong>Job {job.id} · {job.document}</strong><p>{!job.status || job.status === 'Normal' ? 'Waiting in Windows queue' : job.status} · {job.pages > 0 ? `${job.printedPages}/${job.pages} pages reported` : 'Page count not reported'} · {timestamp(job.submittedAt)}</p><p>Queued or spooling does not confirm paper output. If this job stays here without printing, check this queue’s connection before using recovery.</p></div>)}
        {actualPrinter && jobs.data?.length === 0 && <p>No jobs are currently waiting in this printer’s Windows queue. Completed jobs may disappear from this list.</p>}
        </>}
        </>}
      </section>
    </div>
    </div>
    <section className="order-print-history"><h2>Print submission history</h2>{data.historyError && <p role="alert">{data.historyError}</p>}
      {!data.printHistory.length && <p>No print submissions are recorded for this order.</p>}
      {data.printHistory.map(row => <p key={row.id}>{timestamp(row.created_at)} · {String(row.metadata.printerName ?? 'Printer unavailable')} · {String(row.metadata.side ?? 'all')} sides · {Array.isArray(row.metadata.pages) ? row.metadata.pages.join(', ') : 'Pages unavailable'} · {String(row.metadata.copies ?? '')} copies</p>)}
    </section>
  </div>
}
