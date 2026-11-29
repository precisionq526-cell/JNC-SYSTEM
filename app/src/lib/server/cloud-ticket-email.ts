import 'server-only'
import nodemailer from 'nodemailer'
import QRCode from 'qrcode'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { pickupToken } from '@/lib/sop/pickup-token'
import { canEmailTicket, canEmailReady, canEmailReceived, DEFAULT_TICKET_SENDER, ticketEmailContent, readyEmailContent, receivedEmailContent, type EmailOrder } from '@/lib/kiosk/ticket-email'

interface CloudEmailJob {
  order_id: string; kind: 'ticket' | 'ready' | 'received'; recipient: string; event_at: string; lease_id: string; attempts: number
}
export async function cloudTicketEmailSummary() {
  const result = await supabaseAdmin.from('cloud_ticket_emails').select('status').limit(10000)
  if (result.error) throw new Error('The shared ticket email queue could not be loaded.')
  const rows = (result.data ?? []) as { status: string }[]
  return { queued: rows.filter(row => ['queued','sending'].includes(row.status)).length,
    sent: rows.filter(row => row.status === 'sent').length, failed: rows.filter(row => ['failed','review'].includes(row.status)).length }
}
export async function retryCloudTicketEmails() {
  const result = await supabaseAdmin.from('cloud_ticket_emails').update({ status: 'queued', next_attempt_at: new Date().toISOString(), error: null }).eq('status', 'failed')
  if (result.error) throw new Error('The shared email jobs could not be retried.')
  await runCloudTicketEmails()
}
export async function runCloudTicketEmails(orderId?: string) {
  if (!process.env.SMTP_PASS) return
  const claimed = await supabaseAdmin.rpc('claim_cloud_ticket_emails', { p_order_id: orderId ?? null, p_limit: orderId ? 3 : 10 })
  if (claimed.error) throw new Error('The shared ticket email queue is unavailable.')
  for (const job of (claimed.data ?? []) as CloudEmailJob[]) {
    const update = async (values: Record<string, unknown>) => {
      const result = await supabaseAdmin.from('cloud_ticket_emails').update({ ...values, updated_at: new Date().toISOString() })
        .eq('order_id', job.order_id).eq('kind', job.kind).eq('lease_id', job.lease_id).eq('status', 'sending')
      if (result.error) throw new Error('Ticket email delivery state could not be saved.')
    }
    let transport: ReturnType<typeof nodemailer.createTransport> | undefined
    let attemptingDelivery = false
    try {
      const found = await supabaseAdmin.from('orders').select('*').eq('id', job.order_id).maybeSingle()
      if (found.error || !found.data) throw new Error('The order could not be rechecked before email.')
      const order = found.data as EmailOrder, ready = job.kind === 'ready', received = job.kind === 'received'
      const allowed = received ? canEmailReceived(order,job.event_at) : ready ? canEmailReady(order, job.event_at) : canEmailTicket(order, job.event_at)
      const event = received ? order.created_at : ready ? order.completed_at : order.ticket_released_at
      if (!allowed || !event || Date.parse(event) !== Date.parse(job.event_at)) {
        const error = order.status === 'collected' ? 'The customer collected the order before delivery.'
          : ready ? 'This print is no longer ready for pickup or its completion has changed.'
          : 'The order is no longer eligible for this notification.'
        await update({ status: 'cancelled', error })
        continue
      }
      if (order.customer_email?.trim() !== job.recipient) { await update({ status: 'review', error: 'The recipient changed. Confirm the address before retrying.' }); continue }
      const qr = received ? null : await QRCode.toBuffer('JNC:' + pickupToken(order.id), { width: 440, margin: 2, errorCorrectionLevel: 'M' })
      const port = Number(process.env.SMTP_PORT || 465)
      if (![465, 587].includes(port)) throw new Error('SMTP requires TLS on port 465 or 587.')
      const sender = process.env.SMTP_USER?.trim() || DEFAULT_TICKET_SENDER
      transport = nodemailer.createTransport({ host: process.env.SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465, requireTLS: true,
        auth: { user: sender, pass: process.env.SMTP_PASS.replace(/\s/g, '') }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 30000 })
      attemptingDelivery = true
      const sent = await transport.sendMail({ from: { name: 'JandC Internet Cafe and Services', address: sender }, to: job.recipient,
        messageId: '<jnc-' + job.kind + '-' + order.id + '@jnc.local>', ...(received ? receivedEmailContent(order) : ready ? readyEmailContent(order) : ticketEmailContent(order)),
        attachments: qr ? [{ filename: (order.offline_ticket_number || order.order_number) + '-pickup-qr.png', content: qr, contentType: 'image/png', contentDisposition: 'attachment' }] : [] })
      if (!sent.accepted.length) throw new Error('The recipient server did not accept this email.')
      await update({ status: 'sent', sent_at: new Date().toISOString(), error: null })
    } catch (error) {
      const failure = error as { command?: string; responseCode?: number }
      const safe = !attemptingDelivery || ['CONN','EHLO','HELO','AUTH','STARTTLS','MAIL FROM','RCPT TO'].some(command => failure.command?.startsWith(command)) || (failure.responseCode ?? 0) >= 400
      await update({ status: safe ? 'failed' : 'review', next_attempt_at: new Date(Date.now() + 900000).toISOString(),
        error: safe ? 'Email was not sent. Check the sender setup and retry.' : 'Email send could not be confirmed. Check the sender Sent folder before retrying.' }).catch(() => {})
    } finally { transport?.close() }
  }
}
