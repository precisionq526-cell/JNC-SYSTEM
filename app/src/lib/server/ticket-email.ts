import 'server-only'
import nodemailer from 'nodemailer'
import QRCode from 'qrcode'
import { localDatabase, cachedValue, cacheValue } from '@/lib/sop/local-store'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { pickupToken } from '@/lib/sop/pickup-token'
import { canEmailTicket, canEmailReady, DEFAULT_TICKET_SENDER, ticketEmailContent, readyEmailContent, type EmailOrder, type TicketEmailJob } from '@/lib/kiosk/ticket-email'
import { isCloudDeployment, sharedOrdersEnabled } from './deployment'
import { runCloudTicketEmails } from './cloud-ticket-email'

const PREFIX = 'ticket-email:'
const READY_PREFIX = 'ready-email:'
const state = globalThis as typeof globalThis & { ticketMailStarted?: boolean; ticketMailBusy?: boolean; ticketMailWakePending?: boolean; ticketMailPromise?: Promise<void> }
const fields = 'id,source,customer_email,customer_name,order_number,offline_ticket_number,ticket_released_at,status,is_paid,customer_notes,payment_method,student_status,service_options,completed_at'
function enabledAt() {
  localDatabase().prepare('INSERT OR IGNORE INTO kv VALUES(?,?,?)').run('ticket-email-enabled-at', JSON.stringify(new Date().toISOString()), new Date().toISOString())
  return cachedValue<string>('ticket-email-enabled-at')!.value
}
function readyEnabledAt() {
  localDatabase().prepare('INSERT OR IGNORE INTO kv VALUES(?,?,?)').run('ready-email-enabled-at', JSON.stringify(new Date().toISOString()), new Date().toISOString())
  return cachedValue<string>('ready-email-enabled-at')!.value
}
export function ticketEmailConfiguration() {
  const sender = process.env.SMTP_USER?.trim() || DEFAULT_TICKET_SENDER
  return { sender, configured: !!process.env.SMTP_PASS?.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender) }
}
export function ticketEmailState(orderId: string) { return cachedValue<TicketEmailJob>(PREFIX + orderId)?.value ?? null }
export function readyEmailState(orderId: string) { return cachedValue<TicketEmailJob>(READY_PREFIX + orderId)?.value ?? null }
export function ticketEmailSummary() {
  const rows = localDatabase().prepare('SELECT value FROM kv WHERE key LIKE ? OR key LIKE ? ORDER BY updated_at DESC LIMIT 1000').all(PREFIX + '%', READY_PREFIX + '%')
  const jobs = rows.map(row => JSON.parse(String(row.value)) as TicketEmailJob)
  return { queued: jobs.filter(job => ['queued','sending'].includes(job.status)).length, sent: jobs.filter(job => job.status === 'sent').length,
    failed: jobs.filter(job => ['failed','review'].includes(job.status)).length }
}
export function queueReleasedTicket(order: EmailOrder) {
  queueEmail(order, 'ticket')
}
export function queueReadyOrder(order: EmailOrder) {
  queueEmail(order, 'ready')
}
function queueEmail(order: EmailOrder, kind: 'ticket' | 'ready') {
  if (sharedOrdersEnabled()) {
    // The database trigger owns enqueueing. Only one installation can claim a send.
    if (!isCloudDeployment()) void runCloudTicketEmails(order.id).catch(() => {})
    return
  }
  if (!(kind === 'ready' ? canEmailReady(order, readyEnabledAt()) : canEmailTicket(order, enabledAt()))) return
  const now = new Date().toISOString()
  const job: TicketEmailJob = { orderId: order.id, orderNumber: order.offline_ticket_number ?? order.order_number,
    recipient: order.customer_email!.trim(), status: 'queued', attempts: 0, createdAt: now, updatedAt: now, nextAttemptAt: now,
    kind, ...(kind === 'ready' ? {completedAt:order.completed_at!} : {}) }
  const inserted = localDatabase().prepare("INSERT INTO kv VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE json_extract(kv.value,'$.status')='cancelled'").run((kind === 'ready' ? READY_PREFIX : PREFIX) + order.id, JSON.stringify(job), now)
  if (inserted.changes) wakeTicketEmailWorker()
}
function wakeTicketEmailWorker() {
  state.ticketMailWakePending = true
  // The job is durable before starting SMTP. The customer/staff request never
  // waits for SMTP, and a second release during a send wakes the same worker.
  void runTicketEmailWorker({ discover: false })
}
export async function queueOrderTicket(orderId: string) {
  const row = await supabaseAdmin.from('orders').select(fields).eq('id', orderId).abortSignal(AbortSignal.timeout(7000)).maybeSingle()
  if (!row.error && row.data) queueReleasedTicket(row.data as EmailOrder)
}
export async function queueOrderReady(orderId: string) {
  const row = await supabaseAdmin.from('orders').select(fields).eq('id', orderId).abortSignal(AbortSignal.timeout(7000)).maybeSingle()
  if (!row.error && row.data) queueReadyOrder(row.data as EmailOrder)
}
export function retryTicketEmails() {
  if (sharedOrdersEnabled()) return
  const rows = localDatabase().prepare("SELECT key,value FROM kv WHERE (key LIKE ? OR key LIKE ?) AND json_extract(value,'$.status')='failed'").all(PREFIX + '%', READY_PREFIX + '%')
  for (const row of rows) { const job = JSON.parse(String(row.value)) as TicketEmailJob; cacheValue(String(row.key), { ...job, status:'queued', error:undefined, nextAttemptAt:new Date().toISOString() }) }
  wakeTicketEmailWorker()
}
export function runTicketEmailWorker({ discover = true } = {}): Promise<void> {
  if (sharedOrdersEnabled()) return runCloudTicketEmails().catch(() => {})
  if (state.ticketMailBusy) return state.ticketMailPromise ?? Promise.resolve()
  state.ticketMailBusy = true
  state.ticketMailWakePending = false
  state.ticketMailPromise = deliverTicketEmails(discover).finally(() => {
    state.ticketMailBusy = false
    state.ticketMailPromise = undefined
    if (state.ticketMailWakePending) queueMicrotask(() => void runTicketEmailWorker({ discover: false }))
  })
  return state.ticketMailPromise
}
async function deliverTicketEmails(discover: boolean) {
  try {
    // Starting this feature does not email historical customers. An approval made
    // after activation is also discovered here if a request ended before enqueueing.
    const since = enabledAt()
    const completedSince = readyEnabledAt()
    if (discover) {
      const [released, completed] = await Promise.all([
        supabaseAdmin.from('orders').select(fields).eq('source','online').gte('ticket_released_at',since).order('ticket_released_at',{ascending:false}).limit(1000).abortSignal(AbortSignal.timeout(7000)),
        supabaseAdmin.from('orders').select(fields).eq('source','online').eq('status','completed').gte('completed_at',completedSince).order('completed_at',{ascending:false}).limit(1000).abortSignal(AbortSignal.timeout(7000)),
      ])
      for (const order of released.data ?? []) queueReleasedTicket(order as EmailOrder)
      for (const order of completed.data ?? []) queueReadyOrder(order as EmailOrder)
    }
    const config = ticketEmailConfiguration()
    if (!config.configured) return
    const rows = localDatabase().prepare("SELECT key,value FROM kv WHERE (key LIKE ? OR key LIKE ?) AND ((json_extract(value,'$.status')='sending' AND updated_at<?) OR (json_extract(value,'$.status') IN ('queued','failed') AND json_extract(value,'$.nextAttemptAt')<=?)) ORDER BY updated_at LIMIT 20").all(PREFIX + '%', READY_PREFIX + '%', new Date(Date.now()-300000).toISOString(), new Date().toISOString())
    let processed = 0
    for (const row of rows) {
      const job = JSON.parse(String(row.value)) as TicketEmailJob
      if (job.status === 'sending') {
        if (Date.now() - Date.parse(job.updatedAt) > 300000) cacheValue(String(row.key), { ...job, status:'review', error:'The previous send was interrupted. Check the sender’s Sent folder before sending another email.' })
        continue
      }
      if (Date.parse(job.nextAttemptAt) > Date.now()) continue
      const result = await supabaseAdmin.from('orders').select(fields).eq('id',job.orderId).abortSignal(AbortSignal.timeout(7000)).maybeSingle()
      if (result.error || !result.data) continue
      const order = result.data as EmailOrder
      const ready = job.kind === 'ready'
      if (!(ready ? canEmailReady(order,completedSince) && order.completed_at === job.completedAt : canEmailTicket(order,since))) { cacheValue(String(row.key), { ...job, status:'cancelled', updatedAt:new Date().toISOString() }); continue }
      if (order.customer_email?.trim() !== job.recipient) { cacheValue(String(row.key), { ...job, status:'review', error:'The customer email changed. Confirm the recipient before sending.' }); continue }
      const now = new Date().toISOString()
      const sending = { ...job, status:'sending', attempts:job.attempts + 1, updatedAt:now }
      const claim = localDatabase().prepare("UPDATE kv SET value=?,updated_at=? WHERE key=? AND json_extract(value,'$.status') IN ('queued','failed')").run(JSON.stringify(sending),now,String(row.key))
      if (!claim.changes) continue
      processed++
      let transport: ReturnType<typeof nodemailer.createTransport> | undefined
      try {
        const qr = await QRCode.toBuffer('JNC:'+pickupToken(order.id), { width:440, margin:2, errorCorrectionLevel:'M' })
        const port = Number(process.env.SMTP_PORT || 465)
        if (![465,587].includes(port)) throw Error('SMTP port must use TLS on 465 or STARTTLS on 587.')
        transport = nodemailer.createTransport({ host:process.env.SMTP_HOST || 'smtp.gmail.com', port, secure:port===465, requireTLS:true,
          auth:{user:config.sender,pass:process.env.SMTP_PASS!.replace(/\s/g,'')}, connectionTimeout:10000, greetingTimeout:10000, socketTimeout:30000 })
        const delivered = await transport.sendMail({ from:{name:'JandC Internet Cafe and Services',address:config.sender}, to:job.recipient,
          messageId:`<jnc-${ready?'ready':'ticket'}-${order.id}@jnc.local>`, ...(ready ? readyEmailContent(order) : ticketEmailContent(order)),
          attachments:[{filename:job.orderNumber+'-pickup-qr.png',content:qr,contentType:'image/png',contentDisposition:'attachment'}] })
        if (!delivered.accepted.length) throw Error('The recipient mail server did not accept this ticket.')
        cacheValue(String(row.key), { ...sending, status:'sent', sentAt:new Date().toISOString(), error:undefined })
      } catch (error) {
        const failure = error as { code?: string; command?: string; responseCode?: number }
        const safeRetry = ['CONN','EHLO','HELO','AUTH','STARTTLS','MAIL FROM','RCPT TO'].some(command => failure.command?.startsWith(command)) || (failure.responseCode ?? 0) >= 400
        cacheValue(String(row.key), { ...sending, status:safeRetry?'failed':'review', nextAttemptAt:new Date(Date.now()+900000).toISOString(),
          error:safeRetry?'Email was not accepted. Check sender authentication and connection, then retry.':'Email send could not be confirmed. Check the sender’s Sent folder before sending another email.' })
      } finally { transport?.close() }
    }
    if (rows.length === 20 && processed > 0) state.ticketMailWakePending = true
  } catch { /* Persistent jobs remain queued while the database or mail service is unavailable. */ }
}
export function startTicketEmailWorker() {
  if (state.ticketMailStarted) return
  state.ticketMailStarted = true
  if (sharedOrdersEnabled()) {
    void runTicketEmailWorker()
    const timer = setInterval(() => void runTicketEmailWorker(), 30000); timer.unref()
    return
  }
  enabledAt()
  readyEnabledAt()
  void runTicketEmailWorker()
  const timer = setInterval(() => void runTicketEmailWorker(),30000); timer.unref()
}
