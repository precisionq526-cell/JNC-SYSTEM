import type {
  checkAdminDataHealthAction as Health, getAdminAnalyticsAction as Analytics,
  getAdminDashboardAction as Dashboard, getAdminHardwareSnapshotAction as Hardware,
  getAdminHistoryAction as History, getAdminNotificationsAction as Notifications,
  getAdminOperationalStatusAction as Operations, getAdminOrdersAction as Orders,
  getAdminProfilesAction as Profiles, getAdminQueueAction as Queue,
  getAdminServiceConfigurationAction as ServiceConfiguration, getAdminSettingsAction as Settings,
  scanAdminPrintersAction as Printers,
} from '@/lib/actions/admin-data'
import type { getAdminOrderDetailAction as OrderDetail } from '@/lib/actions/admin-order-detail'
import type { getDailyOperationsReportAction as DailyReport } from '@/lib/actions/sop-reports'
import type { getHistoryPageAction as HistoryPage } from '@/lib/actions/order-history'
import type { getPrinterInspectionsAction as PrinterInspections } from '@/lib/actions/printer-inspections'
import type { getRecoverySnapshotAction as Recovery } from '@/lib/actions/sop-recovery'
import type { getWindowsPrintJobsAction as PrintJobs } from '@/lib/actions/print-jobs'
import type { getSopSettingsAction as SopSettings } from '@/lib/actions/sop-operations'
import type { getWalletSettingsAction as WalletSettings } from '@/lib/actions/wallet-settings'

async function read<T>(kind: string, params: Record<string, string> = {}): Promise<T> {
  const query = new URLSearchParams({ kind, ...params })
  const response = await fetch('/api/admin/read?' + query, {
    credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(60000),
  })
  const result = await response.json()
  if (!result || typeof result.ok !== 'boolean') throw new Error('Invalid admin data response')
  return result as T
}

type ReadResult<Action extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<Action>>
function readAction<Action extends (...args: never[]) => Promise<unknown>>(
  kind: string,
  params: Record<string, string> = {},
): Promise<ReadResult<Action>> {
  return read<ReadResult<Action>>(kind, params)
}

export function checkAdminDataHealthAction(): Promise<ReadResult<typeof Health>> { return readAction<typeof Health>('health') }
export function getAdminAnalyticsAction(date: string): Promise<ReadResult<typeof Analytics>> { return readAction<typeof Analytics>('analytics', { date }) }
export function getAdminDashboardAction(): Promise<ReadResult<typeof Dashboard>> { return readAction<typeof Dashboard>('dashboard') }
export function getAdminHardwareSnapshotAction(): Promise<ReadResult<typeof Hardware>> { return readAction<typeof Hardware>('hardware') }
export function getAdminHistoryAction(): Promise<ReadResult<typeof History>> { return readAction<typeof History>('history') }
export function getAdminNotificationsAction(): Promise<ReadResult<typeof Notifications>> { return readAction<typeof Notifications>('notifications') }
export function getAdminOperationalStatusAction(): Promise<ReadResult<typeof Operations>> { return readAction<typeof Operations>('operations') }
export function getAdminOrdersAction(): Promise<ReadResult<typeof Orders>> { return readAction<typeof Orders>('orders') }
export function getAdminProfilesAction(): Promise<ReadResult<typeof Profiles>> { return readAction<typeof Profiles>('profiles') }
export function getAdminQueueAction(lane?: Parameters<typeof Queue>[0]): Promise<ReadResult<typeof Queue>> {
  return readAction<typeof Queue>('queue', lane ? { lane } : {})
}
export function getAdminServiceConfigurationAction(): Promise<ReadResult<typeof ServiceConfiguration>> { return readAction<typeof ServiceConfiguration>('service-configuration') }
export function getAdminSettingsAction(): Promise<ReadResult<typeof Settings>> { return readAction<typeof Settings>('settings') }
export function scanAdminPrintersAction(force = false): Promise<ReadResult<typeof Printers>> { return readAction<typeof Printers>('printers', force ? { force: '1' } : {}) }
export function getAdminOrderDetailAction(orderId: string): Promise<ReadResult<typeof OrderDetail>> {
  return readAction<typeof OrderDetail>('order-detail', { orderId })
}
export function getDailyOperationsReportAction(date: string): Promise<ReadResult<typeof DailyReport>> {
  return readAction<typeof DailyReport>('daily-report', { date })
}
export function getHistoryPageAction(search = '', page = 0): Promise<ReadResult<typeof HistoryPage>> {
  return readAction<typeof HistoryPage>('history-page', { search, page: String(page) })
}
export function getPrinterInspectionsAction(): Promise<ReadResult<typeof PrinterInspections>> {
  return readAction<typeof PrinterInspections>('printer-inspections')
}
export function getRecoverySnapshotAction(): Promise<ReadResult<typeof Recovery>> { return readAction<typeof Recovery>('recovery') }
export function getSopSettingsAction(): Promise<ReadResult<typeof SopSettings>> { return readAction<typeof SopSettings>('sop-settings') }
export function getWalletSettingsAction(): Promise<ReadResult<typeof WalletSettings>> { return readAction<typeof WalletSettings>('wallet-settings') }
export function getWindowsPrintJobsAction(printerName: string): Promise<ReadResult<typeof PrintJobs>> {
  return readAction<typeof PrintJobs>('print-jobs', { printerName })
}
