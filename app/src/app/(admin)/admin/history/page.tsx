'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Download, FileText, Pencil, Search, Trash2, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { getAdminQueueAction, getHistoryPageAction } from '@/lib/admin/read-client'
import { exportOrderHistoryAction, editOrderHistoryAction, archiveOrderHistoryAction } from '@/lib/actions/order-history'
import { customerLabel, exportCsv, money, specifications, timestamp } from '@/lib/admin/display'
import { pickupDeadline } from '@/lib/queue/scheduling'
import type { HistoryRecord } from '@/lib/admin/history-record'
import { useAdminData } from '@/components/admin/use-admin-data'
import DataStatus from '@/components/admin/data-status'
import AdminDialog from '@/components/admin/admin-dialog'
import { EmptyOrders, OrderTimeline, QueueMetrics, StatusBadge } from '@/components/admin/order-ui'

export default function HistoryPage() {
  const [search, setSearch] = useState(''), [query, setQuery] = useState(''), [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false), [editing, setEditing] = useState<HistoryRecord | null>(null), [archiving, setArchiving] = useState<HistoryRecord | null>(null)
  const [fields, setFields] = useState({ customer_name: '', customer_email: '', customer_phone: '', admin_notes: '' })
  useEffect(() => { const timer = setTimeout(() => { setQuery(search.trim()); setPage(0) }, 250); return () => clearTimeout(timer) }, [search])
  const load = useCallback(() => getHistoryPageAction(query, page), [query, page])
  const state = useAdminData(load, 30000)
  const loadSummary = useCallback(() => getAdminQueueAction('walk-in'), [])
  const summary = useAdminData(loadSummary, 30000)
  const refresh = async () => { await Promise.all([state.refresh(), summary.refresh()]) }
  const updatedAt = [state.updatedAt, summary.updatedAt].filter((value): value is string => !!value).sort()[0] ?? null
  const rows = state.data?.rows ?? []
  const act = async (action: () => Promise<{ok: boolean; error?: string}>, message: string) => {
    setBusy(true)
    try { const result = await action(); if (!result.ok) throw Error(result.error); toast.success(message); setEditing(null); setArchiving(null); await state.refresh() }
    catch (error) { toast.error(error instanceof Error ? error.message : 'The update could not be confirmed. Refresh before retrying.') }
    finally { setBusy(false) }
  }
  const download = async () => {
    setBusy(true)
    try {
      const result = await exportOrderHistoryAction(query)
      if (!result.ok) throw Error(result.error)
      exportCsv('jandc-order-history.csv', [
        ['Order ID', 'Order number', 'Customer', 'Email', 'Phone', 'Category', 'Source', 'Status', 'Submitted', 'Scheduled pickup', 'Confirmed', 'Printing started', 'Finishing started', 'Completed', 'Collected', 'Configuration JSON', 'Total', 'Paid', 'Payment method', 'Notes', 'Record origin'],
        ...result.records.map(o => [o.id, o.order_number, customerLabel(o), o.customer_email, o.customer_phone, pickupDeadline(o.service_options) ? 'Scheduled' : 'Walk-in', o.source, o.status, o.created_at, pickupDeadline(o.service_options), o.confirmed_at, o.started_at, o.finishing_at, o.completed_at, o.collected_at, JSON.stringify(o.service_options), o.total_price, o.is_paid, o.payment_method, o.admin_notes, o.history_origin]),
      ])
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Export failed.') }
    finally { setBusy(false) }
  }
  const edit = (row: HistoryRecord) => { setEditing(row); setFields({customer_name: row.customer_name ?? '', customer_email: row.customer_email ?? '', customer_phone: row.customer_phone ?? '', admin_notes: row.admin_notes ?? ''}) }
  return <div className="admin-page ref-history-page">
    <section className="history-queue-summary" aria-labelledby="history-summary-title">
      <div className="ref-page-heading"><div><h1 id="history-summary-title">Queue summary</h1><p>{!summary.data ? 'Current walk-in queue estimates and recorded print history.' : summary.data.settings.dispatchMode === 'walkins-first' ? 'Walk-ins stay in arrival order; scheduled work follows when walk-ins clear.' : 'Urgent pickups and long waits receive priority in the print queue.'}</p></div><DataStatus error={state.error ?? (summary.error ? `Queue summary: ${summary.error}` : null)} loading={state.loading || summary.loading} updatedAt={updatedAt} refresh={refresh} refreshIntervalSeconds={30} /></div>
      <QueueMetrics metrics={summary.data?.telemetry} />
      <p className="helper-note">Live walk-in queue estimates. Completed and closed orders are listed below.</p>
    </section>
    <div className="ref-queue-toolbar history-toolbar">
      <label className="ref-search"><Search size={18}/><input aria-label="Search history by Order ID" placeholder="Search Order ID" value={search} onChange={e => setSearch(e.target.value)}/></label>
      <button className="button button-outline" disabled={busy || !!state.error || !state.data} onClick={() => void download()}><Download size={16}/>Export CSV</button>
    </div>
    {state.data?.setupPending && <p className="ref-error">History is available to read and export. Apply 20261027_verified_print_workflow.sql to enable corrections and archival.</p>}
    {[{title: 'Walk-in print history', scheduled: false}, {title: 'Scheduled print history', scheduled: true}].map(group => {
      const orders = rows.filter(o => !!pickupDeadline(o.service_options) === group.scheduled)
      return <section className="ref-history-section" key={group.title}><div className="ref-history-heading"><h2>{group.title}</h2></div><div className="ref-history-list">
        {orders.map(o => <article className={'ref-history-card ' + (group.scheduled ? 'ref-border-purple' : 'ref-border-red')} key={o.id}>
          <div className="ref-history-card-heading"><FileText size={25}/><div>{o.history_origin === 'imported' ? <b>{o.order_number} · Imported history</b> : <Link href={'/admin/orders/' + o.id}>{o.order_number}</Link>}<p>{customerLabel(o)}</p></div><StatusBadge status={o.status} history/>
            <button className="button button-outline" aria-label={'Edit history ' + o.order_number} disabled={busy || state.data?.setupPending} onClick={() => edit(o)}><Pencil size={16}/></button><button className="button button-outline" aria-label={'Remove history ' + o.order_number} disabled={busy || state.data?.setupPending} onClick={() => setArchiving(o)}><Trash2 size={16}/></button>
          </div>
          <div className="ref-history-card-body"><div><OrderTimeline order={o}/><p>Confirmed: {timestamp(o.confirmed_at)}</p><p>Finishing: {timestamp(o.finishing_at)}</p><p>Scheduled pickup: {timestamp(pickupDeadline(o.service_options))}</p></div><div className="ref-history-specs"><h3>Print specifications</h3><p>{specifications(o.service_options)}</p>{o.admin_notes && <p>Staff notes: {o.admin_notes}</p>}</div><div className="ref-history-payment"><strong>{money(o.total_price)}</strong><span>{o.is_paid ? 'Paid' : 'Unpaid'} · {o.payment_method ?? 'Not recorded'}</span></div></div>
        </article>)}
        {!orders.length && <EmptyOrders>{state.loading ? 'Loading history…' : state.error ? 'History is unavailable. Use Refresh now.' : 'No matching records on this page.'}</EmptyOrders>}
      </div></section>
    })}
    <div className="ref-pagination"><span>Page {page + 1} · {rows.length} records</span><div><button disabled={busy || page === 0} onClick={() => setPage(p => p - 1)}>Previous</button><button disabled={busy || !state.data?.hasMore} onClick={() => setPage(p => p + 1)}>Next</button></div></div>
    {editing && <AdminDialog titleId="history-edit-title" busy={busy} onClose={() => setEditing(null)}><button className="ref-modal-close" aria-label="Close history editor" disabled={busy} onClick={() => setEditing(null)}><X size={20}/></button><h2 id="history-edit-title">Edit {editing.order_number}</h2><p>Customer details and notes may be corrected. Production timestamps, payment, status, and print settings are retained.</p>{([['customer_name','Customer name'],['customer_email','Email'],['customer_phone','Phone'],['admin_notes','Staff notes']] as const).map(([key,label]) => <label key={key} className="ref-field">{label}<input value={fields[key]} maxLength={key === 'admin_notes' ? 2000 : key === 'customer_email' ? 254 : key === 'customer_phone' ? 30 : 120} type={key === 'customer_email' ? 'email' : 'text'} onChange={e => setFields(f => ({...f,[key]:e.target.value}))}/></label>)}<div className="ref-modal-actions"><button className="button button-outline" disabled={busy} onClick={() => setEditing(null)}>Cancel</button><button className="button button-primary" disabled={busy} onClick={() => void act(() => editOrderHistoryAction(editing.id, fields), 'History correction saved with an audit record.')}>Save correction</button></div></AdminDialog>}
    {archiving && <AdminDialog titleId="history-archive-title" busy={busy} onClose={() => setArchiving(null)}><h2 id="history-archive-title">Remove {archiving.order_number} from history?</h2><p>This archives the history entry. Its order, files, production records and audit trail are preserved.</p><div className="ref-modal-actions"><button className="button button-outline" disabled={busy} onClick={() => setArchiving(null)}>Keep record</button><button className="button button-primary" disabled={busy} onClick={() => void act(() => archiveOrderHistoryAction(archiving.id), 'History entry archived.')}>Confirm removal</button></div></AdminDialog>}
  </div>
}
