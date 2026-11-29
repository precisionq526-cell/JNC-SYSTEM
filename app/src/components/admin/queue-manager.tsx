'use client'

import Link from 'next/link'
import { useCallback, useState } from 'react'
import { CalendarDays, CheckCircle2, Download, Filter, Printer, Users } from 'lucide-react'
import toast from 'react-hot-toast'
import { getAdminDashboardAction, getAdminQueueAction } from '@/lib/admin/read-client'
import { updateQueueCapacityAction } from '@/lib/actions/admin-data'
import { customerLabel, exportCsv, timestamp } from '@/lib/admin/display'
import { pickupDeadline } from '@/lib/queue/scheduling'
import { ORDER_SORTS, type OrderSort } from '@/lib/queue/order-sort'
import { saveQueueAlgorithmAction } from '@/lib/actions/queue-algorithm'
import { useAdminData } from './use-admin-data'
import DataStatus from './data-status'
import { compactSpecs, EmptyOrders, OrderProgressAction, OrderTimeline, QueueMetrics, STATUS_LABELS, StatusBadge } from './order-ui'

export function QueueManager({ lane = 'all' }: { lane?: 'all' | 'walk-in' | 'schedule' }) {
  const load = useCallback(() => getAdminQueueAction(lane), [lane])
  const state = useAdminData(load)
  const completedState = useAdminData(getAdminDashboardAction, 30000)
  const [busy, setBusy] = useState(false), [search, setSearch] = useState('')
  const data = state.data
  const sort = data?.settings.laneAlgorithms?.[lane === 'schedule' ? 'schedule' : 'walk-in'] ?? 'dispatch'
  const changeAlgorithm = async (algorithm: OrderSort) => {
    setBusy(true)
    try { const result = await saveQueueAlgorithmAction(lane === 'schedule' ? 'schedule' : 'walk-in', algorithm); if (!result.ok) toast.error(result.error); else { toast.success('Dispatch algorithm saved.'); await state.refresh() } }
    catch { toast.error('Could not save the algorithm. Refresh before retrying.') }
    finally { setBusy(false) }
  }
  const refresh = async () => { await Promise.all([state.refresh(), completedState.refresh()]) }
  const laneOrders = data?.orders ?? []
  const orders = laneOrders.filter(o => o.order_number.toLowerCase().includes(search.trim().toLowerCase()) || o.id.toLowerCase().includes(search.trim().toLowerCase()))
  const processing = data?.orders.filter(order => order.status === 'processing' || order.status==='finishing').length ?? 0
  const readyForPickup = completedState.data?.filter(o => o.status === 'completed' && !o.disposal_recorded_at && (lane === 'all' || !!pickupDeadline(o.service_options) === (lane === 'schedule')) && o.order_number.toLowerCase().includes(search.trim().toLowerCase())) ?? []
  const changeCapacity = async (value: number) => {
    setBusy(true)
    try { const result = await updateQueueCapacityAction(value); if (!result.ok) toast.error(result.error); else { toast.success('Staff availability saved.'); await state.refresh() } }
    catch { toast.error('Staff availability could not be saved. Refresh and try again.') }
    finally { setBusy(false) }
  }
  const exportStudy = () => {
    if (!data) return
    exportCsv('jandc-queue-time-study.csv', [['Order number', 'Channel', 'Arrival time', 'Service start', 'Service end', 'Waiting minutes', 'Service minutes', 'Total minutes'], ...data.observations.map(row => [row.orderNumber, row.source, row.arrivalAt, row.startedAt, row.completedAt, row.waitMinutes, row.serviceMinutes, row.totalMinutes])])
  }
  const estimate = (minutes: number | null) => minutes !== null && state.updatedAt ? timestamp(new Date(Date.parse(state.updatedAt) + minutes * 60000).toISOString()) : null
  const groups = [
    { label: 'Queued orders', tone: 'red', Icon: Printer, rows: orders.filter(o => ['pending','queued'].includes(o.status)) },
    { label: 'Printing / finishing', tone: 'purple', Icon: Printer, rows: orders.filter(o => o.status === 'processing' || o.status==='finishing') },
    { label: STATUS_LABELS.completed, tone: 'green', Icon: CheckCircle2, rows: readyForPickup },
  ]
  return <div className="admin-page ref-queue-page">
    <div className="ref-page-heading"><div><h1>{lane === 'schedule' ? 'Scheduled queue' : 'Walk-in queue'}</h1><p>{lane === 'schedule' ? 'Scheduled orders and customer pickup times.' : 'Walk-in orders follow first-in, first-out priority.'}</p></div><DataStatus {...state} refresh={refresh} /></div>
    <QueueMetrics metrics={data?.telemetry} />
    <p className="helper-note">Live queue averages use walk-in records only.</p>
    <div className="ref-queue-toolbar"><label className="ref-search"><input aria-label="Search queue by Order ID" placeholder="Search Order ID" value={search} onChange={e => setSearch(e.target.value)} /></label>{lane === 'schedule' && <label className="ref-sort"><Filter size={22} /><span>Priority</span><select aria-label="Sort queue" value={sort} disabled={busy || !data || !!state.error} onChange={e => void changeAlgorithm(e.target.value as OrderSort)}>{ORDER_SORTS.filter(([key]) => key !== 'id').map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>}<details className="ref-queue-options"><summary><Users size={16} />Queue controls</summary><div><label>Active processing staff<select aria-label="Active processing staff" value={data?.settings.activeServers ?? ''} disabled={!data?.settings.isConfigured || busy || !!state.error} onChange={e => void changeCapacity(Number(e.target.value))}>{!data && <option value="">Loading…</option>}<option value="0">0 — Queue paused</option><option value="1">1 staff slot</option><option value="2">2 staff slots</option></select></label><span>{processing} currently processing</span><Link href={lane === 'schedule' ? '/admin/walk-ins' : '/admin/scheduled'}>{lane === 'schedule' ? 'View walk-ins' : 'View scheduled queue'}</Link><button onClick={exportStudy} disabled={!data?.observations.length || !!state.error}><Download size={16} />Export time study</button></div></details></div>
    {data && !data.settings.isConfigured && <p className="ref-error" role="alert">Queue setup pending. Staff capacity and wait estimates are unavailable.</p>}
    {lane === 'schedule' ? <div className="ref-board ref-scheduled-board">{groups.map(group => <section key={group.tone} className={`ref-board-column ref-tone-${group.tone}`}><h2 className="ref-board-heading"><span><group.Icon size={24} />{group.label}</span><b>{group.tone === 'green' ? completedState.data ? group.rows.length : '—' : data ? group.rows.length : '—'}</b></h2><div className="ref-board-scroll">{group.rows.map(o => {
      const planned = orders.find(row => row.id === o.id)
      return <article className="ref-scheduled-card" key={o.id}><div className="ref-scheduled-card-heading">{o.status === 'completed' ? <span className="ref-order-number">{o.order_number}</span> : <Link href={'/admin/orders/' + o.id}>{o.order_number}</Link>}<StatusBadge status={o.status} /></div><p className="ref-customer-caption">{customerLabel(o)}</p><p>{o.estimated_duration_minutes ?? 'Unknown'} min processing · Priority: {planned?.dispatch.reason ?? 'Completed'}</p><p className="ref-compact-specs"><Printer size={14} />{compactSpecs(o.service_options)}</p><OrderTimeline order={o} estimate={planned ? estimate(planned.dispatch.estimatedCompletionMinutes) : null} /><div className="ref-preferred-pickup"><CalendarDays size={25} /><div><small>Customer preferred pickup</small><b>{timestamp(pickupDeadline(o.service_options))}</b><span>Customer-selected pickup time</span></div></div><OrderProgressAction order={o} refresh={refresh} disabled={!!state.error || !data?.settings.isConfigured} /></article>
    })}{!group.rows.length && <EmptyOrders>{state.loading || (group.tone === 'green' && completedState.loading) ? 'Loading orders…' : group.tone === 'green' && completedState.error ? 'Pickup orders unavailable.' : 'No scheduled orders in this stage.'}</EmptyOrders>}</div></section>)}</div>
      : <div className="ref-walkin-grid">{orders.map(order => <article className={`ref-walkin-card ${order.status === 'processing' ? 'ref-border-red' : 'ref-border-purple'}`} key={order.id}>
        <div className="ref-walkin-heading"><div><Link href={'/admin/orders/' + order.id}>Order {order.order_number}</Link><p>{customerLabel(order)}</p></div><StatusBadge status={order.status} /></div>
        <dl className="ref-walkin-details"><div><dt>Position in queue</dt><dd>{order.dispatch.position ? `#${order.dispatch.position}` : 'In service'}</dd></div><div><dt>Processing time</dt><dd>{order.estimated_duration_minutes ?? 'Unavailable'} min</dd></div><div><dt>Due date</dt><dd>{timestamp(order.pickupAt)}</dd></div><div><dt>Specifications</dt><dd>{compactSpecs(order.service_options)}</dd></div><div><dt>Customer order</dt><dd>{order.pickupAt ? 'Scheduled' : 'Walk-in'}{order.source === 'online' ? ' · Online' : ''}</dd></div><div><dt>Priority status</dt><dd>{order.dispatch.reason}</dd></div></dl>
        <div className="ref-walkin-timeline"><h3>Order timeline</h3><div><span>Arrival time<b>{timestamp(order.created_at)}</b></span><span>Service time<b>{order.started_at ? timestamp(order.started_at) : 'Not started'}</b></span><span>{order.completed_at ? 'Service end' : 'Estimated end'}<b>{order.completed_at ? timestamp(order.completed_at) : estimate(order.dispatch.estimatedCompletionMinutes) || 'Unavailable'}</b></span></div></div>
        <div className="ref-walkin-footer"><span>{order.dispatch.estimatedWaitMinutes === null ? 'Waiting estimate unavailable' : ['processing','finishing'].includes(order.status) ? 'Currently in service' : `Estimated wait: ${order.dispatch.estimatedWaitMinutes} min`}</span><OrderProgressAction order={order} refresh={refresh} disabled={!!state.error || !data?.settings.isConfigured} /></div>
      </article>)}{!orders.length && <EmptyOrders>{state.loading ? 'Loading queue…' : state.error ? 'Queue unavailable. Use Refresh now.' : `No active ${lane === 'walk-in' ? 'walk-in ' : ''}orders.`}</EmptyOrders>}</div>}
    {lane === 'schedule' && completedState.error && <p className="ref-error" role="alert">Pickup orders: {completedState.error}</p>}
    {lane !== 'schedule' && <details className="ref-model-details"><summary>Queue estimates and timing data</summary><p>The model uses the last 60 minutes of walk-in arrivals and up to 500 completed walk-in orders from the last seven days. A wait estimate requires measured service and stable admin and printer stages.</p>{data && <dl><div><dt>Arrival intervals</dt><dd>{data.telemetry.arrivalSampleCount}</dd></div><div><dt>Usable service samples</dt><dd>{data.telemetry.serviceSampleCount}</dd></div><div><dt>Hourly traffic</dt><dd>{data.traffic.classification}</dd></div></dl>}</details>}
  </div>
}
