import { ticketIsHeld } from '../sop/workflow'

export function businessDateBounds(date: string) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const stamp = Date.parse(date + 'T00:00:00+08:00')
  if (!Number.isFinite(stamp) || new Date(stamp + 28_800_000).toISOString().slice(0, 10) !== date) return null
  return { start: new Date(stamp).toISOString(), end: new Date(stamp + 86_400_000).toISOString() }
}

export function emptyBusinessTotals() {
  return { walkIn: 0, scheduled: 0, unpaidCents: 0 }
}

export function addBusinessOrder(totals: ReturnType<typeof emptyBusinessTotals>, order: {
  status: string
  service_options: Record<string, unknown>
  total_price: number | string
  is_paid: boolean
  payment_method?: string | null
  customer_notes?: string | null
  disposal_recorded_at?: string | null
}) {
  const scheduled = order.service_options?.['Transaction Type'] === 'schedule'
  if (scheduled) totals.scheduled++
  else totals.walkIn++
  const amount = Math.round(Number(order.total_price) * 100)
  if (!Number.isFinite(amount) || amount < 0) return
  if (!order.is_paid && !scheduled && !order.disposal_recorded_at && !ticketIsHeld(order)
    && ['pending', 'queued', 'processing', 'finishing', 'completed'].includes(order.status)) totals.unpaidCents += amount
}
