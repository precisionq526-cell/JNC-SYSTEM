import { ticketIsHeld } from '@/lib/sop/workflow'
import { validContactEmail } from '@/lib/kiosk/contact'
import { recordedPaymentMethod } from '@/lib/kiosk/payment'
export const DEFAULT_TICKET_SENDER = 'precisionq526@gmail.com'
export interface EmailOrder {
  id: string; source: string; customer_email: string | null; customer_name: string | null
  order_number: string; offline_ticket_number?: string | null; ticket_released_at?: string | null
  status: string; is_paid: boolean; customer_notes?: string | null; payment_method?: string | null
  completed_at?: string | null
  created_at?: string
  student_status?: 'none' | 'pending' | 'approved' | 'rejected'; service_options: Record<string, unknown>
}
export type TicketEmailStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'review' | 'cancelled'
export interface TicketEmailJob {
  orderId: string; orderNumber: string; recipient: string; status: TicketEmailStatus
  attempts: number; createdAt: string; updatedAt: string; nextAttemptAt: string
  error?: string; sentAt?: string
  kind?: 'ticket' | 'ready' | 'received'; completedAt?: string; receivedAt?: string
}
export function canEmailReceived(order: EmailOrder, enabledAt: string): boolean {
  return ['online','kiosk'].includes(order.source) && !['cancelled','failed','collected'].includes(order.status)
    && !!order.created_at && Date.parse(order.created_at) >= Date.parse(enabledAt)
    && validContactEmail(order.customer_email ?? '')
}
export function canEmailReady(order: EmailOrder, enabledAt: string): boolean {
  return ['online','kiosk'].includes(order.source) && order.status === 'completed' && !ticketIsHeld(order)
    && !!order.completed_at && Date.parse(order.completed_at) >= Date.parse(enabledAt)
    && validContactEmail(order.customer_email ?? '')
}
export function canEmailTicket(order: EmailOrder, enabledAt: string): boolean {
  return order.source === 'online' && !ticketIsHeld(order)
    && !['cancelled','failed','collected'].includes(order.status) && !!order.ticket_released_at
    && Date.parse(order.ticket_released_at) >= Date.parse(enabledAt)
    && validContactEmail(order.customer_email ?? '')
}
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!))
export function receivedEmailContent(order: EmailOrder) {
  const name=order.customer_name || 'Customer'
  const payment=order.is_paid ? 'Your payment is confirmed.' : recordedPaymentMethod(order) === 'cash' && order.service_options['Transaction Type'] !== 'schedule'
    ? 'Payment is due at pickup.' : 'Your payment is awaiting staff verification.'
  const reference=!ticketIsHeld(order) && order.ticket_released_at ? order.offline_ticket_number || order.order_number : null
  return {
    subject:'JandC · Order received'+(reference?' · '+reference:''),
    text:`Hello ${name},\n\nWe received your printing order.${reference?'\nOrder ID: '+reference:''}\n${payment}\n\nStaff will review and process your request. We will email you again when your prints are ready for pickup.\n\nJandC Internet Cafe and Services`,
    html:`<div style="font-family:Arial,sans-serif;color:#15263f;max-width:560px;margin:auto;padding:24px"><h1>Order received</h1><p>Hello ${escape(name)}. We received your printing order.</p>${reference?'<p><strong>Order ID: '+escape(reference)+'</strong></p>':''}<p>${escape(payment)}</p><p>Staff will review and process your request. We will email you again when your prints are ready for pickup.</p><p>JandC Internet Cafe and Services</p></div>`,
  }
}
export function ticketEmailContent(order: EmailOrder) {
  const number = order.offline_ticket_number ?? order.order_number
  const name = order.customer_name || 'Customer'
  const pickup = typeof order.service_options['Pickup At'] === 'string' ? Date.parse(order.service_options['Pickup At']) : NaN
  const pickupText = Number.isFinite(pickup) ? new Date(pickup).toLocaleString('en-PH', { timeZone:'Asia/Manila', dateStyle:'medium', timeStyle:'short' }) : 'Collect during the shop’s pickup hours once your order is ready.'
  const confirmation = order.is_paid ? 'Your payment is confirmed and your ticket is ready.' : 'Your order is confirmed. Pay at the counter when you collect your prints.'
  const payment = order.is_paid ? 'Payment received.' : recordedPaymentMethod(order) === 'cash' ? 'Cash payment is due at pickup.' : 'Check payment details with the shop.'
  return {
    subject: 'Your JandC pickup ticket · ' + number,
    text: `Hello ${name},\n\n${confirmation}\nOrder number: ${number}\n${payment}\nPickup: ${pickupText}\n\nYour pickup QR is attached. Keep it private and show it at collection. Ticket approval does not mean printing is finished; check the order status before travelling.\n\nJandC Internet Cafe and Services`,
    html: `<div style="font-family:Arial,sans-serif;color:#15263f;max-width:560px;margin:auto"><div style="background:#15263f;color:white;padding:24px;border-radius:16px 16px 0 0"><strong>JandC Internet Cafe and Services</strong></div><div style="padding:28px;border:1px solid #e4e7eb"><h1 style="font-size:24px">Your ticket is ready</h1><p>Hello ${escape(name)}. ${escape(confirmation)}</p><p style="font-size:26px;font-weight:bold;color:#a72329">${escape(number)}</p><p>${escape(payment)}</p><p>Your signed pickup QR is attached as a PNG file. Keep it private and show it when collecting your prints.</p><p>${escape(pickupText)}</p><p style="color:#657083;font-size:13px">Ticket approval does not mean printing is finished. Check your order status before travelling.</p></div></div>`,
  }
}

export function readyEmailContent(order: EmailOrder) {
  const number = order.offline_ticket_number ?? order.order_number, name = order.customer_name || 'Customer'
  const payment = order.is_paid ? 'Payment received. Bring your pickup QR when collecting your order.'
    : 'Cash payment is due at pickup. Pay at the counter before collecting your order.'
  return {
    subject: 'Your JandC order is finished · ' + number,
    text: `Hello ${name},\n\nYour order ${number} is finished and ready for pickup. Staff have confirmed that the printing and selected finishing work are complete.\n\n${payment}\nCollect during the shop’s pickup hours. Your pickup QR is attached; keep it private and show it at collection.\n\nJandC Internet Cafe and Services`,
    html: `<div style="font-family:Arial,sans-serif;color:#15263f;max-width:560px;margin:auto"><div style="background:#15263f;color:white;padding:24px"><strong>JandC Internet Cafe and Services</strong></div><div style="padding:28px;border:1px solid #e4e7eb"><h1 style="font-size:24px">Your order is finished</h1><p>Hello ${escape(name)}. Staff have confirmed that your printing and selected finishing work are complete.</p><p style="font-size:26px;font-weight:bold">${escape(number)}</p><p>${escape(payment)}</p><p>Collect during the shop’s pickup hours. Your private pickup QR is attached. Show it at the counter when collecting your order.</p></div></div>`,
  }
}
