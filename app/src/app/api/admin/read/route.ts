import {
  checkAdminDataHealthAction, getAdminAnalyticsAction, getAdminDashboardAction,
  getAdminHardwareSnapshotAction, getAdminHistoryAction, getAdminNotificationsAction,
  getAdminOperationalStatusAction, getAdminOrdersAction, getAdminProfilesAction,
  getAdminQueueAction, getAdminServiceConfigurationAction, getAdminSettingsAction,
  scanAdminPrintersAction,
} from '@/lib/actions/admin-data'
import { getAdminOrderDetailAction } from '@/lib/actions/admin-order-detail'
import { getDailyOperationsReportAction } from '@/lib/actions/sop-reports'
import { getHistoryPageAction } from '@/lib/actions/order-history'
import { getPrinterInspectionsAction } from '@/lib/actions/printer-inspections'
import { getRecoverySnapshotAction } from '@/lib/actions/sop-recovery'
import { getWindowsPrintJobsAction } from '@/lib/actions/print-jobs'
import { getSopSettingsAction } from '@/lib/actions/sop-operations'
import { getWalletSettingsAction } from '@/lib/actions/wallet-settings'

export const dynamic = 'force-dynamic'

type ReadResponse = { ok: boolean; error?: string }
type ReadHandler = (params: URLSearchParams) => Promise<ReadResponse>

const reads: Record<string, ReadHandler> = {
  analytics: params => getAdminAnalyticsAction(params.get('date') ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })),
  dashboard: () => getAdminDashboardAction(),
  hardware: () => getAdminHardwareSnapshotAction(),
  health: () => checkAdminDataHealthAction(),
  history: () => getAdminHistoryAction(),
  notifications: () => getAdminNotificationsAction(),
  'order-detail': params => getAdminOrderDetailAction(params.get('orderId') ?? ''),
  operations: () => getAdminOperationalStatusAction(),
  orders: () => getAdminOrdersAction(),
  profiles: () => getAdminProfilesAction(),
  'daily-report': params => getDailyOperationsReportAction(params.get('date') ?? ''),
  'history-page': params => getHistoryPageAction(params.get('search') ?? '', Number(params.get('page') ?? '0')),
  'printer-inspections': () => getPrinterInspectionsAction(),
  queue: params => {
    const lane = params.get('lane')
    return getAdminQueueAction(lane === 'walk-in' || lane === 'schedule' || lane === 'all' ? lane : undefined)
  },
  'service-configuration': () => getAdminServiceConfigurationAction(),
  settings: () => getAdminSettingsAction(),
  recovery: () => getRecoverySnapshotAction(),
  'sop-settings': () => getSopSettingsAction(),
  'wallet-settings': () => getWalletSettingsAction(),
  'print-jobs': params => getWindowsPrintJobsAction(params.get('printerName') ?? ''),
  printers: params => scanAdminPrintersAction(params.get('force') === '1'),
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const kind = params.get('kind')
  const headers = { 'Cache-Control': 'private, no-store' }
  if (!kind || !Object.hasOwn(reads, kind)) return Response.json({ ok: false, error: 'Unknown admin data request.' }, { status: 404, headers })
  if (kind === 'queue' && params.has('lane') && !['all', 'walk-in', 'schedule'].includes(params.get('lane') ?? '')) {
    return Response.json({ ok: false, error: 'Invalid queue.' }, { status: 400, headers })
  }
  // Every allowlisted action verifies the current user and admin role before reading.
  // GET reads run independently of the browser's serialized Server Action queue.
  try {
    const result = await reads[kind](params)
    const status = result.ok ? 200 : result.error === 'Unauthorized' ? 401 : 503
    return Response.json(result, { status, headers })
  } catch { return Response.json({ ok: false, error: 'Admin data could not be refreshed.' }, { status: 503, headers }) }
}
