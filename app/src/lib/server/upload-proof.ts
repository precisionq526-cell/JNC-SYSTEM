import 'server-only'
import { createHmac, timingSafeEqual } from 'node:crypto'

export const UPLOAD_BUCKET = 'order-staging'
export const DERIVED_BUCKET = 'order-derived'
export const MAX_ORDER_BYTES = 200 * 1024 * 1024
export interface UploadReference {
  path: string; name: string; type: string; size: number; sha256: string
  session: string; expires: number; signature: string
}

export function uploadSigningKey() {
  const key = process.env.KIOSK_UPLOAD_SIGNING_KEY || process.env.KIOSK_TICKET_SIGNING_KEY
  if (!key || key.length < 32) throw new Error('Online uploads are not configured. Set a private signing key on the server.')
  return key
}
function mac(value: string) { return createHmac('sha256', uploadSigningKey()).update('upload-v1:' + value).digest('base64url') }
function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
export function signSession(id: string) { return id + '.' + mac('session:' + id) }
export function readSession(value?: string): string | null {
  if (!value || !/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(value)) return null
  const [id, signature] = value.split('.')
  return equal(signature, mac('session:' + id)) ? id : null
}
function payload(ref: Omit<UploadReference, 'signature'>) {
  return JSON.stringify([ref.path, ref.name, ref.type, ref.size, ref.sha256, ref.session, ref.expires])
}
export function signUpload(ref: Omit<UploadReference, 'signature'>): UploadReference {
  return { ...ref, signature: mac(payload(ref)) }
}
export function verifyUpload(value: unknown, session: string, now = Date.now()): UploadReference {
  if (!value || typeof value !== 'object') throw new Error('Invalid upload reference.')
  const ref = value as UploadReference
  if (typeof ref.name !== 'string' || ref.name.length < 1 || ref.name.length > 255
    || typeof ref.type !== 'string' || ref.type.length > 150 || !Number.isSafeInteger(ref.size)
    || ref.size < 1 || ref.size > MAX_ORDER_BYTES || !/^[a-f0-9]{64}$/.test(ref.sha256)
    || ref.session !== session || !Number.isSafeInteger(ref.expires) || ref.expires <= now
    || ref.expires > now + 2 * 3600_000 || typeof ref.path !== 'string'
    || !ref.path.startsWith(session + '/') || !/^[a-f0-9-]{36}\/[a-f0-9-]{36}$/.test(ref.path)
    || typeof ref.signature !== 'string' || !equal(ref.signature, mac(payload(ref)))) {
    throw new Error('This upload expired or belongs to another browser. Retry with your saved file.')
  }
  return ref
}
