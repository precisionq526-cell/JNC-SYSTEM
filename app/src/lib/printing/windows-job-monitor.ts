import 'server-only'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
import { hostname } from 'node:os'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { scanWindowsPrinters } from '@/lib/hardware/windows-printers'

export interface PrintEvidence {
  requestId: string; printerName: string; jobId?: number
  state: 'submitted' | 'accepted' | 'printing' | 'completed' | 'failed' | 'cancelled' | 'unknown'
  engine?: 'sumatra'; exitCode?: number
  serverName?: string
  completionSource?: 'windows-event-307' | 'windows-job-completed'; error?: string; observedAt?: string
}
interface MonitorInput { requestId: string; printerName: string; since: string; jobId?: number; engine?: string; documentPath?: string; settings?: string }
export async function observeWindowsPrint(input: MonitorInput): Promise<PrintEvidence> {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(process.cwd(), 'scripts', 'observe-order-print.ps1'),
    '-PrinterName', input.printerName, '-RequestId', input.requestId, '-Since', input.since]
  if (input.jobId) args.push('-JobId', String(input.jobId))
  if (input.engine && input.documentPath && input.settings) args.push('-Engine', input.engine, '-DocumentPath', input.documentPath, '-PrintSettings', input.settings)
  let result: {stdout:string}
  try { result = await promisify(execFile)('powershell.exe', args, { windowsHide: true, timeout: input.engine ? 50000 : 15000, encoding: 'utf8', maxBuffer: 1024 * 1024 }) }
  catch (error) {
    const failure=error as {stderr?:string;killed?:boolean;code?:string}
    const reason=failure.killed || failure.code==='ETIMEDOUT' ? 'Windows did not answer before the timeout. The submission result is uncertain.'
      : failure.stderr?.trim().slice(0,1200) || 'The Windows print helper could not run.'
    throw Error('Print server '+hostname()+': '+reason+' Open Check printing setup on this PC for the engine, spooler and account checks.')
  }
  const evidence = JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim()) as PrintEvidence
  if (evidence.requestId !== input.requestId || evidence.printerName !== input.printerName || !['submitted', 'accepted', 'printing', 'completed', 'failed', 'cancelled', 'unknown'].includes(evidence.state)) throw new Error('Windows returned a print observation for a different request.')
  if (evidence.state === 'submitted' && (!input.engine || evidence.engine !== 'sumatra' || evidence.exitCode !== 0)) throw new Error('The print engine did not confirm successful submission.')
  return evidence
}
const worker = globalThis as typeof globalThis & { printMonitorStarted?: boolean; printMonitorBusy?: boolean }
export async function runPrintMonitor() {
  if (worker.printMonitorBusy || process.platform !== 'win32') return
  worker.printMonitorBusy = true
  try {
    const runs = await supabaseAdmin.from('order_print_runs').select('*,orders!inner(status)').in('status', ['submitting', 'accepted', 'printing', 'unknown', 'failed'])
      .in('orders.status', ['pending', 'queued', 'processing', 'finishing']).order('created_at', { ascending: false }).limit(100)
    if (runs.error) return // Missing migration or disconnected database: never advance orders.
    const snapshot = runs.data?.length ? await scanWindowsPrinters().catch(() => null) : null
    const installed = new Set(snapshot?.printers.map(printer => printer.name) ?? [])
    for (const run of runs.data ?? []) {
      // Another test/server PC sharing the database must not downgrade this
      // server's print jobs merely because its own Windows queue is empty.
      if (!installed.has(run.printer_name) || (run.evidence?.serverName && run.evidence.serverName !== snapshot?.computerName)) continue
      try {
        // The durable receipt may hold the only successful Windows completion
        // observation if the database was briefly unavailable after printing.
        const root = process.env.KIOSK_RUNTIME_PATH || path.join(process.env.KIOSK_LOCAL_PATH || 'C:\\KioskFiles', '.runtime')
        const ledger = JSON.parse(await fs.readFile(path.join(root, 'print-receipts', run.id + '.json'), 'utf8').catch(() => '{}'))
        const receiptEvidence = ledger.status === 'submitted' ? ledger.receipt?.evidence as PrintEvidence | undefined : undefined
        if (!run.accepted_at && receiptEvidence?.state === 'submitted') await supabaseAdmin.rpc('submit_order_print', { p_request_id: run.id, p_evidence: receiptEvidence })
        if (!run.accepted_at && receiptEvidence?.jobId && ['accepted', 'printing', 'completed'].includes(receiptEvidence.state)) {
          const accepted = await supabaseAdmin.rpc('accept_order_print', { p_request_id: run.id, p_evidence: receiptEvidence })
          if (accepted.error) continue
        }
        const evidence = receiptEvidence?.state === 'completed' ? receiptEvidence : await observeWindowsPrint({ requestId: run.id, printerName: run.printer_name, since: run.created_at, jobId: run.evidence?.jobId })
        if (snapshot?.computerName) evidence.serverName = snapshot.computerName
        if (!run.accepted_at && evidence.jobId && ['accepted', 'printing', 'completed'].includes(evidence.state)) {
          const accepted = await supabaseAdmin.rpc('accept_order_print', { p_request_id: run.id, p_evidence: evidence })
          if (accepted.error) continue
        }
        if (evidence.state === 'accepted') continue
        if (evidence.state === run.status && evidence.state !== 'completed') continue
        await supabaseAdmin.rpc('observe_order_print', { p_request_id: run.id, p_state: evidence.state, p_evidence: evidence, p_error: evidence.error ?? null })
      } catch (error) {
        // Preserve the confirmed job ID and expose access/spooler problems on
        // the order instead of leaving the dashboard silently stuck.
        const message = error instanceof Error ? error.message.slice(0, 1500) : 'Windows print status could not be read.'
        try {
          await supabaseAdmin.rpc('observe_order_print', { p_request_id: run.id, p_state: 'unknown',
            p_evidence: { requestId: run.id, printerName: run.printer_name, jobId: run.evidence?.jobId, state: 'unknown', serverName: snapshot?.computerName, observedAt: new Date().toISOString() }, p_error: message })
        } catch { /* Retry on the next monitor cycle if the database is unavailable. */ }
      }
    }
    // Reconcile both active print stages to recover if the completed run was
    // saved but its final order transition was interrupted.
    const activeOrders = await supabaseAdmin.from('orders').select('id').in('status', ['processing', 'finishing']).limit(100)
    for (const order of activeOrders.data ?? []) await supabaseAdmin.rpc('reconcile_order_print', { p_order_id: order.id })
  } finally { worker.printMonitorBusy = false }
}
export function startPrintMonitor() {
  if (worker.printMonitorStarted || process.platform !== 'win32' || !process.env.SUPABASE_SERVICE_ROLE_KEY) return
  worker.printMonitorStarted = true
  void runPrintMonitor()
  const timer = setInterval(() => void runPrintMonitor(), 7000); timer.unref()
}
