import 'server-only'
import { scanWindowsPrinters, type PrinterScanSnapshot } from '@/lib/hardware/windows-printers'
import { isCloudDeployment, sharedOrdersEnabled } from '@/lib/server/deployment'
import { supabaseAdmin } from '@/lib/supabase/admin'

const FRESH_MS = 90_000
const KEY = 'queue-live-resources'
const state = globalThis as typeof globalThis & { queueAdminPresence?: Map<string, number> }

export function recordActiveAdmin(userId: string) {
  const presence = state.queueAdminPresence ??= new Map()
  presence.set(userId, Date.now())
}

function readResources(scan: PrinterScanSnapshot | null, now = Date.now()) {
  const presence = state.queueAdminPresence
  if (presence) for (const [id, lastSeen] of presence) {
    if (now - lastSeen >= FRESH_MS) presence.delete(id)
  }
  const fresh = scan && scan.spoolerRunning === true && !scan.refreshError && now - Date.parse(scan.scannedAt) < FRESH_MS
  const printers = fresh ? scan.printers.filter(printer => !printer.isVirtual
    && ['idle', 'printing', 'warming_up'].includes(printer.status) && !printer.issues.length) : []
  const rates = printers.flatMap(printer => {
    const ppm = printer.pagesPerMinute
    return ppm != null && Number.isFinite(ppm) && ppm > 0 ? [ppm] : []
  })
  return {
    activeAdmins: presence?.size ?? 0,
    activePrinters: printers.length,
    pagesPerMinute: rates.length && rates.length === printers.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : null,
    checkedAt: now,
  }
}

export async function publishQueueResources(scan: PrinterScanSnapshot) {
  const resources = readResources(scan)
  if (sharedOrdersEnabled() && !isCloudDeployment()) {
    const result = await supabaseAdmin.from('cloud_order_settings').upsert({ key: KEY, value: resources, updated_at: new Date().toISOString() })
      .abortSignal(AbortSignal.timeout(3000))
    if (result.error) throw new Error('Could not share current printer and admin counts.')
  }
  return resources
}

export async function loadQueueResources() {
  if (isCloudDeployment()) {
    const result = await supabaseAdmin.from('cloud_order_settings').select('value').eq('key', KEY).abortSignal(AbortSignal.timeout(3000)).maybeSingle()
    const saved = result.data?.value
    if (!result.error && saved && Date.now() - saved.checkedAt < FRESH_MS) return saved as ReturnType<typeof readResources>
    return readResources(null)
  }
  return readResources(await scanWindowsPrinters().catch(() => null))
}
