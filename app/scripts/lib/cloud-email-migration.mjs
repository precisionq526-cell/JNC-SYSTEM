/** Preserve legacy delivery decisions before the shared worker takes over. */
export function legacyEmailRows(jobs, orders) {
  const byId = new Map(orders.map(order => [order.id, order]))
  return jobs.flatMap(job => {
    const order = byId.get(job.orderId), kind = job.kind === 'received' ? 'received' : job.kind === 'ready' ? 'ready' : 'ticket'
    const event = kind === 'received' ? order?.created_at : kind === 'ready' ? order?.completed_at : order?.ticket_released_at
    if (!order || !event || !['queued','sending','sent','failed','review','cancelled'].includes(job.status)) return []
    return [{
      order_id: job.orderId, kind, recipient: job.recipient, event_at: event,
      status: job.status === 'sending' ? 'review' : job.status, attempts: job.attempts || 0,
      updated_at: job.updatedAt, next_attempt_at: job.nextAttemptAt || job.updatedAt,
      sent_at: job.sentAt || null, error: job.status === 'sending' ? 'The previous local send was interrupted. Check the sender Sent folder before retrying.' : job.error || null,
    }]
  })
}
export async function publishLegacyEmails(client, jobs) {
  for (let offset = 0; offset < jobs.length; offset += 100) {
    const batch = jobs.slice(offset, offset + 100), ids = [...new Set(batch.map(job => job.orderId))]
    const orders = await client.from('orders').select('id,ticket_released_at,completed_at,created_at').in('id', ids)
    if (orders.error) throw Error('Existing ticket email records could not be checked. Shared mail was not activated.')
    const rows = legacyEmailRows(batch, orders.data || [])
    if (!rows.length) continue
    const saved = await client.from('cloud_ticket_emails').upsert(rows, { onConflict: 'order_id,kind', ignoreDuplicates: true })
    if (saved.error) throw Error('Existing ticket email states could not be preserved. Shared mail was not activated.')
  }
}
