'use client'

import { useCallback, useState } from 'react'
import { Banknote, CheckCircle2, ClipboardList, Wallet } from 'lucide-react'
import { getAdminAnalyticsAction } from '@/lib/admin/read-client'
import { money } from '@/lib/admin/display'
import { useAdminData } from '@/components/admin/use-admin-data'
import DataStatus from '@/components/admin/data-status'
import { saveOfflineCounterSalesAction } from '@/lib/actions/sop-reports'

export default function AnalyticsPage() {
  const [date, setDate] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }))
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(() => getAdminAnalyticsAction(date), [date])
  const state = useAdminData(load)
  const data = state.data, metrics = data?.queue.telemetry
  const fmt = (n: number | null | undefined, unit = '') => n != null && Number.isFinite(n) ? n.toFixed(2) + unit : 'Unavailable'
  const values = [
    ['Orders', data?.orders, ClipboardList], ['Collected orders', data?.completed, CheckCircle2],
    ['Recorded paid total', data?.paidTotal == null ? 'Unavailable' : money(data.paidTotal), Wallet],
    ['Unpaid walk-in balance', data ? money(data.unpaidTotal) : 'Unavailable', Banknote],
  ] as const
  const observations = [
    ['Active admins', metrics?.activeAdmins], ['Active printers', metrics?.activePrinters],
    ['Arrival rate (last 60 minutes)', fmt(metrics?.arrivalRatePerMinute, ' orders/min')],
    ['Service rate per admin', fmt(metrics?.adminRate, ' orders/min')],
    ['Service rate per printer', fmt(metrics?.printerRate, ' orders/min')],
    ['Admin utilization', percent(metrics?.adminUtilization)],
    ['Printer utilization', percent(metrics?.printerUtilization)],
    ['Admin departure variability', fmt(metrics?.departureScv)],
    ['Mean admin queue wait', fmt(metrics?.adminWaitMinutes, ' min')],
    ['Mean printer queue wait', fmt(metrics?.printWaitMinutes, ' min')],
    ['Mean total queue wait', fmt(metrics?.averageWaitQueueMinutes, ' min')],
    ['Mean orders waiting', fmt(metrics?.averageQueueLength)],
    ['Mean orders in system', fmt(metrics?.averageSystemLength)],
    ['Waiting burden (target ≤ 30%)', percent(metrics?.waitingBurdenRatio)],
    ['Waiting burden assessment', metrics?.waitingBurdenRatio == null ? 'Unavailable' : metrics.waitingBurdenRatio <= .30 ? 'Within target' : 'Above target'],
    ['Service time proportion', percent(metrics?.serviceTimeProportion)],
    ['Hourly traffic index', fmt(data?.queue.traffic?.value)],
    ['Peak threshold', fmt(data?.queue.traffic?.threshold)],
    ['Traffic classification', data?.queue.traffic?.classification === 'unknown' ? 'Insufficient data' : data?.queue.traffic?.classification],
  ]
  function percent(value: number | null | undefined) { return fmt(value == null ? null : value * 100, '%') }
  const sales = data?.dailySales
  const offline = draft ?? (sales?.offlineSales == null ? '' : String(sales.offlineSales))
  return <div className="admin-page ref-analytics-page">
    <div className="ref-page-heading"><div><h1>Database Analytics</h1><label className="field">Business date (Manila)<input type="date" value={date} disabled={saving} onChange={event => { setDate(event.target.value); setDraft(null); setError('') }}/></label></div><DataStatus {...state} /></div>
    <div className="ref-analytics-metrics">{values.map(([label, value, Icon]) => <div key={label} className="ref-analytics-stat"><span><Icon size={27} /></span><div><h2>{label}</h2><strong>{value ?? 'Unavailable'}</strong></div></div>)}</div>
    {data && <p className="ref-analytics-note">{data.walkIn} walk-in · {data.scheduled} scheduled orders placed on this date. Collection and payment totals use the handover and approval dates.</p>}
    {sales && <section className="sop-card">
      <h2>Daily reconciled sales</h2>
      <p>Cash {money(sales.cash)} · GCash {money(sales.gcash)} · Maya {money(sales.maya)}{sales.other > 0 && <> · Unclassified {money(sales.other)}</>}</p>
      <p>QMS payments received {money(sales.qmsSales)} · Reconciled total {sales.reconciledSales == null ? 'Awaiting counter sales' : money(sales.reconciledSales)}</p>
      <form onSubmit={async event => {
        event.preventDefault()
        setSaving(true); setError('')
        try {
          const result = await saveOfflineCounterSalesAction(date, Number(offline))
          if (!result.ok) { setError(result.error); return }
          await state.refresh()
          setDraft(null)
        } catch { setError('Counter sales could not be confirmed. Refresh and retry.') }
        finally { setSaving(false) }
      }}>
        <label className="field">Manual and USB sales outside QMS (PHP)<input type="number" min="0" step="0.01" max="9999999.99" required value={offline} onChange={event => setDraft(event.target.value)} disabled={saving}/></label>
        <button className="button button-primary" disabled={saving || draft === null || !offline.trim()}>Save counter sales</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>}
    <h2 className="ref-observations-title">Live walk-in queue</h2>
    <p className="ref-observations-note">The admin and printer stages use recent walk-in arrivals, completed timing samples and reported printer speeds. Wait estimates require both stages to be stable.</p>
    <div className="ref-observation-panels">{[observations.slice(0, 9), observations.slice(9)].map((group, i) => <dl key={i}>{group.map(([label, value]) => <div key={String(label)}><dt>{label}</dt><dd>{value ?? 'Unavailable'}</dd></div>)}</dl>)}</div>
  </div>
}
