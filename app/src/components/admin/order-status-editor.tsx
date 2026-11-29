'use client'

import Link from 'next/link'
import { useState } from 'react'
import { X } from 'lucide-react'
import toast from 'react-hot-toast'
import { collectOrderAction } from '@/lib/actions/sop-operations'
import { updateOrderStatusAction } from '@/lib/actions/submit-order'
import { customerLabel, money } from '@/lib/admin/display'
import { announceOrdersChanged } from '@/lib/admin/order-events'
import { orderHoldReason } from '@/lib/sop/workflow'
import type { Order, OrderStatus } from '@/lib/types/database'
import AdminDialog from './admin-dialog'
import { STATUS_LABELS } from './order-ui'

const transitions: Record<OrderStatus, OrderStatus[]> = {
  pending: ['queued', 'cancelled', 'failed'],
  queued: ['pending', 'cancelled', 'failed'],
  processing: ['cancelled', 'failed'],
  finishing: ['cancelled', 'failed'],
  completed: ['collected'],
  collected: [],
  cancelled: [],
  failed: [],
}

export function OrderStatusEditor({ order, disabled, onClose, onSaved, collectionOnly = false }: {
  order: Order & { services?: {name:string} | null }
  disabled: boolean
  onClose: () => void
  onSaved: () => Promise<void>
  collectionOnly?: boolean
}) {
  const [nextStatus, setNextStatus] = useState<OrderStatus>(collectionOnly && order.status === 'completed' ? 'collected' : order.status)
  const [cash, setCash] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const options = transitions[order.status]
  const collecting = nextStatus === 'collected' && order.status === 'completed'
  const hold = collecting ? orderHoldReason(order) : null
  const cashReceived = Number(cash)
  const cashValid = order.is_paid || (!!cash.trim() && Number.isFinite(cashReceived) && cashReceived >= order.total_price && cashReceived <= 999999)
  const canSave = !busy && !disabled && options.includes(nextStatus)
    && (!collecting || (!hold && confirmed && cashValid))

  const save = async () => {
    if (!canSave) return
    setBusy(true)
    setError('')
    try {
      if (collecting) {
        const result = await collectOrderAction({
          ticket: order.order_number,
          confirmed,
          ...(!order.is_paid ? { cashReceived } : {}),
        })
        if (!result.ok) { setError(result.error); return }
        toast.success('Collection recorded. Order moved to History.')
        announceOrdersChanged()
      } else {
        const result = await updateOrderStatusAction(order.id, nextStatus)
        if (!result.ok) { setError(result.error ?? 'Status was not saved.'); return }
        toast.success('Status saved.')
        if (result.warning) toast.error(result.warning)
      }
      await onSaved()
    } catch { setError('Could not confirm the status change. Refresh before retrying.') }
    finally { setBusy(false) }
  }

  return <AdminDialog onClose={onClose} busy={busy} titleId="edit-order-title">
    <button type="button" aria-label="Close order editor" className="ref-modal-close" disabled={busy} onClick={onClose}><X size={20} /></button>
    <h2 id="edit-order-title">{collectionOnly ? 'Mark as done · ' : 'Update '}{order.order_number}</h2>
    <p>{customerLabel(order)} · {order.services?.name}</p>
    {!collectionOnly && <label className="ref-field">Order status
      <select data-dialog-autofocus="" aria-label={`Status for ${order.order_number}`} value={nextStatus} disabled={!options.length || busy} onChange={event => { setNextStatus(event.target.value as OrderStatus); setError('') }}>
        {[order.status, ...options].map(status => <option key={status} value={status}>{status === 'collected' ? 'Done' : STATUS_LABELS[status]}</option>)}
      </select>
    </label>}
    {!options.length && <p>This order is closed. Its status is retained in History.</p>}
    {order.status === 'completed' && !collecting && <p>Select Done after the customer pays and receives the prints.</p>}
    {collecting && (hold ? <p>{hold}. <Link className="ref-file-link" href={`/admin/orders/${order.id}#payment-review`}>Review request</Link></p> : <>
      {!order.is_paid && <label className="ref-field">Cash received (PHP) · {money(order.total_price)} due
        <input type="number" min={order.total_price} max={999999} step="0.01" value={cash} disabled={busy} onChange={event => setCash(event.target.value)} />
      </label>}
      {!order.is_paid && cashValid && <p>Change: {money(cashReceived - order.total_price)}</p>}
      <label className="sop-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
        I verified the customer’s ticket, received any outstanding payment, and handed over the prints.
      </label>
    </>)}
    {['cancelled', 'failed'].includes(nextStatus) && nextStatus !== order.status && <p>This will close the order and remove it from the active queue.</p>}
    {error && <p className="ref-error" role="alert">{error}</p>}
    <div className="ref-modal-actions">
      <button type="button" className="button button-outline" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" className="button button-primary" disabled={!canSave} onClick={() => void save()}>{busy ? 'Saving…' : collectionOnly ? 'Mark as done' : 'Save status'}</button>
    </div>
  </AdminDialog>
}
