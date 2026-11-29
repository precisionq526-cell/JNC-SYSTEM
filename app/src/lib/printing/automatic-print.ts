import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { cachedValue, cacheValue } from '@/lib/sop/local-store'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { scanWindowsPrinters } from '@/lib/hardware/windows-printers'
import { ticketIsHeld } from '@/lib/sop/workflow'
import { chooseAutomaticPrinter, isAutomaticPrinterReady } from './automatic-printer'
import { scheduledProductionGate, walkInProductionReservedHour } from '@/lib/queue/scheduled-production'
import { loadQueueSettings, schedulingJob } from '@/lib/queue/queue-service'
import { rankWaitingJobs } from '@/lib/queue/scheduling'

interface Configuration { enabled: boolean; actorId: string; computerName: string; revision: string; updatedAt: string }
interface Activity { checkedAt: string; message: string; items: { orderNumber: string; message: string }[] }
const CONFIG = 'automatic-print:configuration', STATUS = 'automatic-print:activity'
const worker = globalThis as typeof globalThis & { automaticPrintStarted?: boolean; automaticPrintBusy?: boolean }
const configuration = () => {
  const saved=cachedValue<Configuration>(CONFIG)?.value
  return saved?.actorId && saved.computerName===hostname() ? saved : undefined
}
export function automaticPrintingState() {
  const config = configuration()
  return { mode: config?.enabled === false ? 'manual' as const : 'automatic' as const,
    enabled: config?.enabled === true && config.computerName === hostname(), computerName: hostname(),
    configuredOn: config?.computerName ?? null, activity: cachedValue<Activity>(STATUS)?.value ?? null }
}
export function ensureAutomaticPrinting(actorId: string) {
  if (!configuration()) cacheValue(CONFIG, { enabled:true, actorId, computerName:hostname(), revision:randomUUID(), updatedAt:new Date().toISOString() } satisfies Configuration)
  startAutomaticPrintWorker()
  return automaticPrintingState()
}
export function setAutomaticPrinting(actorId: string, enabled: boolean) {
  cacheValue(CONFIG, { enabled, actorId, computerName:hostname(), revision:randomUUID(), updatedAt:new Date().toISOString() } satisfies Configuration)
  startAutomaticPrintWorker()
  return automaticPrintingState()
}
function requestId(orderId: string, fileId: string) {
  const hash = createHash('sha256').update('jnc-auto-print:' + orderId + ':' + fileId).digest('hex')
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-a${hash.slice(17,20)}-${hash.slice(20,32)}`
}
export async function runAutomaticPrintWorker() {
  if (worker.automaticPrintBusy || process.platform !== 'win32' || process.env.KIOSK_DISABLE_BACKGROUND_WORKERS === '1') return
  // A locked runtime must not crash the dashboard.
  const config = (() => { try { return configuration() } catch { return undefined } })()
  if (!config?.enabled || config.computerName !== hostname()) return
  worker.automaticPrintBusy = true
  const items: Activity['items'] = []
  const report = (message: string) => {
    const previous = cachedValue<Activity>(STATUS)?.value.items ?? []
    const updated = new Set(items.map(item=>item.orderNumber))
    // Keep errors visible through idle/cooldown polls so staff can inspect them.
    const recent = [...items, ...previous.filter(item=>!updated.has(item.orderNumber))].slice(0,20)
    cacheValue(STATUS, { checkedAt: new Date().toISOString(), message, items: recent } satisfies Activity)
  }
  try {
    const scan = await scanWindowsPrinters({force:true})
    if (scan.refreshError) { report('Waiting for a successful Windows printer scan. ' + scan.refreshError); return }
    const available = scan.printers.filter(isAutomaticPrinterReady)
    if (scan.spoolerRunning === false || !available.length) { report('Waiting for an idle physical printer on ' + hostname() + '.'); return }
    const queue = await supabaseAdmin.from('queue_settings').select('active_servers').eq('id', 1).single()
    if (queue.error) throw Error('Queue settings could not be verified. Automatic printing is waiting.')
    if (!(queue.data?.active_servers > 0)) { report('Queue processing is paused. Enable processing staff in Settings to resume automatic printing.'); return }
    const readOrders = (offset: number) => supabaseAdmin.from('orders').select('*,services!inner(slug),order_files(id)')
      .eq('services.slug', 'printing').in('status', ['pending','queued','processing']).order('created_at').order('id')
      .range(offset, offset + 99).abortSignal(AbortSignal.timeout(7000))
    const page = await readOrders(0)
    if (page.error) throw Error('Released orders could not be loaded. Automatic printing will retry.')
    const rows = page.data ?? []
    for (let offset = 100; rows.length === offset; offset += 100) {
      if (offset >= 2000) throw Error('The automatic dispatch queue exceeds the planning limit.')
      const next = await readOrders(offset)
      if (next.error) throw Error('Released orders could not be loaded. Automatic printing will retry.')
      rows.push(...(next.data ?? []))
    }
    const released = rows.filter(order => !ticketIsHeld(order))
    const isScheduled = (order: typeof released[number]) => order.service_options['Transaction Type'] === 'schedule'
    const inProgress = released.filter(order => order.status === 'processing')
    let walkIns = released.filter(order => order.status !== 'processing' && !isScheduled(order))
    let scheduled = released.filter(order => order.status !== 'processing' && isScheduled(order))
    if (walkIns.length && await walkInProductionReservedHour()) walkIns = []
    if (scheduled.length) {
      if (await scheduledProductionGate()) scheduled = []
      else {
        const settings = await loadQueueSettings()
        const candidatesById = new Map(scheduled.map(order => [order.id, order]))
        scheduled = rankWaitingJobs(scheduled.map(schedulingJob), settings, Date.now()).map(row => candidatesById.get(row.job.id)!)
      }
    }
    const candidates = [...inProgress, ...walkIns, ...scheduled]
    const fileIds = candidates.flatMap(order => order.order_files.map((file: {id: string}) => file.id))
    if (!fileIds.length) { report('Waiting for a released printing order.'); return }
    // Any prior attempt, including failed/unknown, requires staff review. Never
    // turn an uncertain or historical submission into an automatic reprint.
    const attempted = new Set<string>()
    const historyIds = [...fileIds,...candidates.map(order=>order.id)]
    for (let offset = 0; offset < historyIds.length; offset += 100) {
      const ids = historyIds.slice(offset, offset + 100)
      const [runs, history] = await Promise.all([
        supabaseAdmin.from('order_print_runs').select('file_id').in('file_id', ids).limit(1000).abortSignal(AbortSignal.timeout(7000)),
        supabaseAdmin.from('audit_log').select('entity_id,metadata').eq('event_type','print_submitted').in('entity_id',ids).limit(1000).abortSignal(AbortSignal.timeout(7000)),
      ])
      if (runs.error || history.error || runs.data?.length === 1000 || history.data?.length === 1000) throw Error('Previous print attempts could not be verified. Automatic printing is waiting for staff review.')
      for (const run of runs.data ?? []) attempted.add(run.file_id)
      for (const entry of history.data ?? []) attempted.add(String(entry.metadata?.fileId ?? entry.entity_id))
    }
    const reserved = new Set<string>(), jobs: Promise<void>[] = []
    for (const order of candidates) {
      const current = configuration()
      if (!current?.enabled || current.revision !== config.revision) break
      const file = order.order_files.find((file: {id:string}) => !attempted.has(file.id)
        && (cachedValue<{retryAt:number}>('automatic-print:retry:' + file.id)?.value.retryAt ?? 0) <= Date.now())
      if (!file) continue
      const needsIdle = order.status !== 'processing' && isScheduled(order)
      const printer = chooseAutomaticPrinter(available.filter(printer=>!reserved.has(printer.name) && (!needsIdle || printer.status === 'idle')), order.service_options)
      if (!printer) { items.push({ orderNumber: order.order_number, message: 'Waiting for a compatible idle printer. Manual two-sided jobs require staff handling.' }); continue }
      reserved.add(printer.name)
      jobs.push((async () => {
        try {
          const { sendAutomaticOrderToPrinter } = await import('./send-to-printer')
          await sendAutomaticOrderToPrinter({ requestId: requestId(order.id, file.id), orderId: order.id, fileId: file.id, printerName: printer.name, side: 'all', manualCopy: 1 }, config.actorId,
            () => { const latest = configuration(); return latest?.enabled === true && latest.revision === config.revision })
          items.push({ orderNumber: order.order_number, message: 'Sent to ' + printer.name + '. Inspect the output, then Mark as complete.' })
        } catch (error) {
          const message=error instanceof Error ? error.message : 'Automatic printing failed. Check printing setup.'
          const waiting=message.startsWith('The printer is no longer idle.') || message.startsWith('Select an available installed printer.') || message.startsWith('Printing mode changed.')
          cacheValue('automatic-print:retry:' + file.id, {retryAt:Date.now()+(waiting?5000:60_000)})
          items.push({ orderNumber: order.order_number, message: message.slice(0,1500) })
        }
      })())
      if (jobs.length >= 2) break // Bound PDF/driver work on low-memory PCs.
    }
    await Promise.all(jobs)
    report(jobs.length ? 'Automatic printing checked the available printers and released files.' : 'Waiting for compatible printers or new unprinted files. Previous attempts require staff review.')
  } catch (error) { report(error instanceof Error ? error.message : 'Automatic printing is waiting for the server connection.') }
  finally { worker.automaticPrintBusy = false }
}
export function startAutomaticPrintWorker() {
  if (worker.automaticPrintStarted || process.platform !== 'win32' || process.env.KIOSK_DISABLE_BACKGROUND_WORKERS === '1') return
  worker.automaticPrintStarted = true
  void runAutomaticPrintWorker().catch(() => {})
  const timer = setInterval(() => void runAutomaticPrintWorker().catch(() => {}), 5000); timer.unref()
}
