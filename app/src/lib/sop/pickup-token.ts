import 'server-only'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { localSecret } from './local-store'
import { isUuid } from '@/lib/utils/uuid'
import { isCloudDeployment } from '@/lib/server/deployment'
export function ticketSigningKey() {
  const configured = process.env.KIOSK_TICKET_SIGNING_KEY
  if (configured && configured.length >= 32) return configured
  if (isCloudDeployment()) throw new Error('Online pickup tickets require the shared shop signing key.')
  return localSecret()
}
export function pickupToken(orderId: string) {
  if (!isUuid(orderId)) throw new Error('Invalid order.')
  return orderId + '.' + createHmac('sha256', ticketSigningKey()).update('pickup-v1:' + orderId).digest('base64url')
}
export function readPickupToken(input: string): string | null {
  let token = input.trim()
  try { if (/^https?:/.test(token)) token = new URL(token).searchParams.get('ticket') ?? '' } catch { return null }
  if (token.startsWith('JNC:')) token = token.slice(4)
  const id = token.split('.')[0]
  if (!isUuid(id) || token.length > 150) return null
  const actual = Buffer.from(token)
  const keys = [ticketSigningKey()]
  // Previously issued shop tickets remain valid during the cloud migration.
  if (!isCloudDeployment() && process.env.KIOSK_TICKET_SIGNING_KEY) keys.push(localSecret())
  return keys.some(key => { const expected = Buffer.from(id + '.' + createHmac('sha256', key).update('pickup-v1:' + id).digest('base64url')); return expected.length === actual.length && timingSafeEqual(expected, actual) }) ? id : null
}
