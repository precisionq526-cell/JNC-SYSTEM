'use client'
import { useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { announceOrdersChanged } from '@/lib/admin/order-events'

export interface PrintCompletion { status: 'completed' | 'collected'; completedAt: string | null }
export function CompletePrintButton({ orderId, onCompleted, disabled = false }: { orderId: string; onCompleted: (completion: PrintCompletion) => Promise<void>; disabled?: boolean }) {
  const [open, setOpen] = useState(false), [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const complete = async () => {
    if (!confirmed || busy) return
    setBusy(true); setError(null)
    try {
      const response = await fetch('/api/admin/print/complete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId, confirmed: true }) })
      const result = await response.json()
      if (!response.ok || !result.ok) throw new Error(result.error ?? 'Completion could not be recorded.')
      if (!['completed','collected'].includes(result.status)) throw new Error('The database has not confirmed completion. Refresh the order and retry.')
      announceOrdersChanged()
      setOpen(false); setConfirmed(false); await onCompleted({ status: result.status, completedAt: result.completedAt ?? null })
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Refresh the order before retrying.') }
    finally { setBusy(false) }
  }
  return <div className="print-completion-control">
    <button type="button" className="button button-primary" disabled={disabled || busy} onClick={() => { setOpen(!open); setError(null) }}><CheckCircle2 size={18} />Mark as complete</button>
    {open && <div className="order-print-receipt"><p>Use this after inspecting the finished output, including any selected finishing work.</p><label className="order-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />I checked that every ordered file, page, copy and finishing task is complete.</label><button type="button" className="button button-primary" disabled={!confirmed || busy} onClick={() => void complete()}>{busy ? 'Saving…' : 'Confirm complete order'}</button><button type="button" className="button button-outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</button></div>}
    {error && <p className="order-error" role="alert">{error}</p>}
  </div>
}
