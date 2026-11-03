'use client'

import Link from 'next/link'
import { BarChart3, CalendarDays, CheckCircle2, Clock3, Cog, FileText, Printer } from 'lucide-react'


import { timestamp } from '@/lib/admin/display'
import type { Order, OrderStatus } from '@/lib/types/database'
import type { GGCMetrics } from '@/lib/queue/ggc-model'

import {type PaymentRecord} from '@/lib/kiosk/payment'
import {ticketIsHeld as awaitingOnlinePayment} from '@/lib/sop/workflow'
import { CompletePrintButton } from './complete-print-button'

export const STATUS_LABELS: Record<OrderStatus, string> = {
  pending: 'Pending', queued: 'In queue', processing: 'Printing', finishing:'Output check / finishing', completed: 'Ready for pickup', collected:'Collected', cancelled: 'Cancelled', failed: 'Failed',
}

export function StatusBadge({ status, history = false }: { status: OrderStatus; history?: boolean }) {
  const Icon = status === 'completed' ? CheckCircle2 : status === 'processing' ? Printer : Clock3
  return <span className="ref-status" data-status={status}><Icon size={17} />{history && status === 'collected' ? 'Collected / archived' : STATUS_LABELS[status]}</span>
}

export function compactSpecs(options: Order['service_options']) {
  return [options?.['Paper Size'], options?.['Print Color'] ?? options?.['Color Mode'], options?.['Pages to print'] ? `Pages: ${options['Pages to print']}` : null,
    options?.Copies ? `${options.Copies} ${Number(options.Copies) === 1 ? 'copy' : 'copies'}` : null].filter(Boolean).join(' · ') || 'Specifications not recorded'
}

export function QueueMetrics({ metrics }: { metrics?: GGCMetrics }) {
  const minutes = (n: number | null | undefined) => n != null && Number.isFinite(n) ? `${n.toFixed(1)} min` : 'Unavailable'
  return <div className="ref-queue-metrics">
    {([
      ['Estimated mean waiting time', metrics?.averageWaitQueueMinutes, Clock3],
      ['Mean service time', metrics?.averageServiceMinutes, Cog],
      ['Mean total time in the system', metrics?.averageSystemMinutes, BarChart3],
    ] as const).map(([label, value, Icon], i) => <div className={`ref-queue-metric ref-metric-${i}`} key={label}>
      <Icon size={42} strokeWidth={i === 1 ? 3 : 2.2} /><div><span>{label}</span><strong>{minutes(value)}</strong></div>
    </div>)}
  </div>
}

export function OrderTimeline({ order, estimate }: { order: Pick<Order, 'created_at' | 'started_at' | 'completed_at'>; estimate?: string | null }) {
  return <div className="ref-timeline">
    <div><CalendarDays size={23} /><span><b>Order arrival</b><small>{timestamp(order.created_at)}</small></span></div>
    <div><Clock3 size={23} /><span><b>Processing start</b><small>{order.started_at ? timestamp(order.started_at) : 'Not started'}</small></span></div>
    <div><CheckCircle2 size={23} /><span><b>{order.completed_at ? 'Completed' : 'Estimated end'}</b><small>{order.completed_at ? timestamp(order.completed_at) : estimate || 'Not available yet'}</small></span></div>
  </div>
}

export function OrderProgressAction({ order, refresh, disabled }: { order: Pick<Order, 'id' | 'order_number' | 'status'> & PaymentRecord & { services?: { slug: string } | null }; refresh: () => Promise<void>; disabled?: boolean }) {
  const held = awaitingOnlinePayment(order)
  const terminal = ['completed','collected'].includes(order.status)
  const serving = order.status === 'processing' || order.status === 'finishing'
  const printService = !order.services || ['printing','id-picture'].includes(order.services.slug)
  return <div>{['completed','collected'].includes(order.status)&&<p className="ref-completion-badge"><CheckCircle2 size={17}/>Marked complete</p>}<Link className="ref-stage-action" href={'/admin/orders/' + order.id + (['completed','collected'].includes(order.status) ? '/completed#completed-order' : held ? '#payment-review' : serving ? '#print-status' : '#print-preview')}>
    {terminal ? <CheckCircle2 size={21} /> : <Printer size={21} />}
    {terminal ? 'View completed order' : held ? 'Review request' : serving ? 'View printing status' : 'View order status'}
  </Link>{serving && printService && !held && <CompletePrintButton orderId={order.id} onCompleted={refresh} disabled={disabled} />}</div>
}

export function EmptyOrders({ children = 'No orders in this stage.' }: { children?: React.ReactNode }) {
  return <div className="ref-empty"><FileText size={28} /><p>{children}</p></div>
}

