import test from 'node:test'
import assert from 'node:assert/strict'
import { legacyEmailRows, publishLegacyEmails } from './lib/cloud-email-migration.mjs'

const at = '2026-11-03T00:00:00.000Z'
const order = { id: 'synthetic-order', ticket_released_at: at, completed_at: at }
const job = { orderId: order.id, recipient: 'synthetic@example.test', updatedAt: at, nextAttemptAt: at, attempts: 2 }
test('cloud activation preserves sent, pending and uncertain local ticket delivery states', () => {
  for (const status of ['sent','queued','failed','review','cancelled','sending']) {
    const [row] = legacyEmailRows([{ ...job, status, sentAt: status === 'sent' ? at : undefined }], [order])
    assert.equal(row.status, status === 'sending' ? 'review' : status)
    assert.equal(row.event_at, at); assert.equal(row.kind, 'ticket'); assert.equal(row.attempts, 2)
    assert.equal(row.sent_at, status === 'sent' ? at : null)
  }
  const [ready] = legacyEmailRows([{ ...job, status: 'sent', kind: 'ready' }], [order])
  assert.equal(ready.kind, 'ready')
  const [received]=legacyEmailRows([{...job,status:'sent',kind:'received'}],[{...order,created_at:at}])
  assert.equal(received.kind,'received');assert.equal(received.event_at,at)
  assert.deepEqual(legacyEmailRows([{ ...job, status: 'queued' }], []), [])
})
test('publishing old jobs never overwrites a newer shared delivery decision and stops on failure', async () => {
  const calls = []
  const client = {
    from(table) {
      if (table === 'orders') return { select() { return this }, async in() { return { data: [order], error: null } } }
      return { async upsert(rows, options) { calls.push({ rows, options }); return { error: null } } }
    },
  }
  await publishLegacyEmails(client, [{ ...job, status: 'sent' }])
  assert.equal(calls[0].rows[0].status, 'sent')
  assert.deepEqual(calls[0].options, { onConflict: 'order_id,kind', ignoreDuplicates: true })
  const broken = { from: () => ({ select() { return this }, async in() { return { error: { message: 'Offline' } } } }) }
  await assert.rejects(publishLegacyEmails(broken, [{ ...job, status: 'queued' }]), /not activated/)
})
