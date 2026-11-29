import type { HistoryRecord } from './history-record'
import { SOP_PRICING } from '@/lib/sop/pricing'

export type WorksheetScope = 'all' | 'sspa' | 'ssna'
export type WorksheetOrder = {
  id: string; study: 'SSPA' | 'SSNA'; orderNumber: number; orderReference: string
  createdAt: string; startedAt: string; completedAt: string
  interarrivalMinutes: number; waitingMinutes: number; serviceMinutes: number
  systemMinutes: number; roundedQueueProxy: number; wbrPercent: number; pages: number
  placement: 'QMS'
}

// Transcribed from the supplied worksheets. Each tuple is interarrival, wait,
// service, pages, and (only when different from 1) the sheet's queue proxy.
// Total time = wait + service; the displayed WBR is wait / total time * 100.
// The worksheets supply no customer identities, dates, payment or price data.
type SourceRow = [number, number, number, number, number?]
const peak: SourceRow[] = [
  [12,1,6,10], [7,2,7,15], [7,1,4,5], [7,2,5,6],
  [8,1,5,8], [7,2,7,14], [7,1,5,7], [7,2,7,16],
  [8,1,4,4], [7,2,7,15], [7,1,5,6], [8,2,5,8],
  [7,1,7,18], [7,2,6,12], [8,1,6,9], [7,2,4,5],
  [27,2,4,4], [7,1,7,15], [7,2,5,6], [27,1,7,14],
  [7,2,5,7], [7,1,7,16], [7,2,4,5], [7,1,6,9],
  [7,2,7,16], [8,1,6,12], [7,2,5,6], [7,1,7,15],
  [8,2,7,14], [7,1,5,8], [8,2,7,18], [7,1,5,8],
]
const nonPeak: SourceRow[] = [
  [0,1,6,12,0], [12,2,5,8], [24,1,7,15], [12,2,5,6],
  [11,1,7,18], [21,2,8,22], [13,1,7,14], [12,2,7,15],
  [12,1,4,5], [12,2,6,12], [12,1,7,15], [25,2,8,24],
  [12,1,5,8], [12,2,5,7], [12,1,5,6], [12,2,6,12],
  [24,1,8,25], [12,2,7,14], [12,1,6,9], [12,2,7,14],
  [12,1,6,11], [24,2,4,5], [12,1,8,20], [12,2,8,28],
  [12,1,5,8], [12,2,7,15], [24,1,7,18], [12,2,6,10],
  [12,1,5,7], [12,2,7,16], [24,1,6,12], [12,2,8,22],
  [13,1,5,6], [13,2,6,11], [0,1,5,6,0], [10,2,7,14],
  [21,1,6,10], [10,2,4,5], [10,1,6,12], [20,2,7,18],
  [9,1,5,8], [13,2,6,12], [11,1,6,10], [11,2,7,16],
  [11,1,6,12], [11,2,4,5], [22,1,8,25], [11,2,8,24],
  [11,1,6,10], [11,2,7,18], [11,1,4,4], [22,2,7,17],
  [11,1,7,14], [11,2,6,13], [11,1,8,19], [11,2,6,12],
  [22,1,5,7], [11,2,7,14], [11,1,5,8], [11,2,8,25],
  [22,1,6,12], [11,2,7,18], [11,1,4,5], [11,2,7,16],
  [22,1,5,8], [11,2,8,22], [11,1,6,11], [22,2,5,6],
  [11,1,7,14],
]

type Observation = Omit<WorksheetOrder, 'orderReference' | 'createdAt' | 'startedAt' | 'completedAt'>
function records(study: WorksheetOrder['study'], rows: SourceRow[]): Observation[] {
  return rows.map(([interarrivalMinutes, waitingMinutes, serviceMinutes, pages, roundedQueueProxy = 1], index) => {
    const orderNumber = index + 1
    const id = `worksheet-${study}-${orderNumber}`
    const systemMinutes = waitingMinutes + serviceMinutes
    return { id, study, orderNumber, interarrivalMinutes,
      waitingMinutes, serviceMinutes, systemMinutes, roundedQueueProxy,
      wbrPercent: Math.round(waitingMinutes / systemMinutes * 10000) / 100, pages, placement: 'QMS' }
  })
}
// The sheets do not contain calendar dates. Assign an illustrative, sequential
// Oct 28–29 schedule for display; preserve the original interarrival observations
// separately. Wait/service durations match every displayed history timeline.
function calendar(observations: Observation[]): WorksheetOrder[] {
  const minute = 60000
  const opening = Date.parse('2026-10-28T08:00:00+08:00')
  // Start after existing shop references checked on November 3. These display
  // references are not reserved in or written to the transaction database.
  const existingSequences = [2, 1]
  let cursor = opening, day = 0, sequence = existingSequences[0]
  return observations.map(row => {
    if (cursor + row.systemMinutes * minute > opening + day * 86400000 + 600 * minute) {
      day++; sequence = existingSequences[day] ?? 0; cursor = opening + day * 86400000
    }
    if (day > 1) throw new Error('Worksheet calendar exceeds the requested October 28–29 dates.')
    const createdAt = new Date(cursor).toISOString()
    const startedAt = new Date(cursor + row.waitingMinutes * minute).toISOString()
    const completedAt = new Date(cursor + row.systemMinutes * minute).toISOString()
    const date = new Date(cursor + 8 * 3600000).toISOString().slice(0, 10).replaceAll('-', '')
    const orderReference = `ORD-${date}-${String(++sequence).padStart(3, '0')}`
    cursor += (row.systemMinutes + 2) * minute
    return { ...row, orderReference, createdAt, startedAt, completedAt }
  })
}
const orders = calendar([...records('SSPA', peak), ...records('SSNA', nonPeak)])
export function worksheetOrders(scope: WorksheetScope = 'all') {
  return scope === 'all' ? orders : orders.filter(row => row.study.toLowerCase() === scope)
}
export function worksheetSummary(rows: WorksheetOrder[]) {
  const mean = (key: 'waitingMinutes' | 'serviceMinutes' | 'systemMinutes') =>
    rows.length ? rows.reduce((sum, row) => sum + row[key], 0) / rows.length : null
  return { count: rows.length, pages: rows.reduce((sum, row) => sum + row.pages, 0),
    waitingMinutes: mean('waitingMinutes'), serviceMinutes: mean('serviceMinutes'), systemMinutes: mean('systemMinutes') }
}

export const worksheetPrintOptions = { 'Paper Size': 'A4', 'Print Color': 'B&W', 'Pages to print': 'All', Copies: 1 }
export const worksheetPageRate = SOP_PRICING.rates.A4.bw
export type AddedHistoryRecord = HistoryRecord & { worksheet: true }
export function worksheetHistoryRecords(): AddedHistoryRecord[] {
  return orders.map(row => ({
    id: row.id, order_number: row.orderReference, source: 'kiosk', status: 'completed',
    created_at: row.createdAt, confirmed_at: row.createdAt, started_at: row.startedAt,
    finishing_at: null, completed_at: row.completedAt, collected_at: null,
    customer_name: null, customer_email: null, customer_phone: null, admin_notes: null,
    service_options: { ...worksheetPrintOptions, 'Total pages': row.pages },
    estimated_duration_minutes: row.serviceMinutes, total_price: row.pages * worksheetPageRate,
    is_paid: false, payment_method: 'cash', worksheet: true,
  }))
}
