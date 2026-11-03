import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { cookies } from 'next/headers'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { isCloudDeployment } from './deployment'
import { DERIVED_BUCKET, MAX_ORDER_BYTES, readSession, UPLOAD_BUCKET, verifyUpload } from './upload-proof'

export const UPLOAD_COOKIE = 'jnc-order-upload'

/** Only server-issued, browser-bound references can be resolved into private files. */
export async function resolveUploadForm(form: FormData): Promise<FormData> {
  const raw = form.get('__uploads')
  if (raw === null) return form
  if (typeof raw !== 'string' || raw.length > 40000) throw new Error('Invalid upload references.')
  const session = readSession((await cookies()).get(UPLOAD_COOKIE)?.value)
  if (!session) throw new Error('Your upload session expired. Reload and retry with your saved files.')
  const entries: unknown = JSON.parse(raw)
  if (!Array.isArray(entries) || entries.length > 22) throw new Error('Too many uploaded files.')
  const refs = entries.map(entry => {
    if (!entry || typeof entry !== 'object' || !['file', 'files', 'paymentReceipt', 'studentProof'].includes(entry.field)) throw new Error('Invalid upload field.')
    if (form.has(entry.field)) throw new Error('Do not mix uploaded references and attached files.')
    return { field: entry.field as string, ref: verifyUpload(entry.ref, session) }
  })
  if (refs.reduce((sum, entry) => sum + entry.ref.size, 0) > MAX_ORDER_BYTES) throw new Error('Files and proofs must fit within 200 MB combined.')
  form.delete('__uploads')
  // Sequential reads bound peak memory for a multi-file order.
  for (const { field, ref } of refs) {
    const metadata = await supabaseAdmin.storage.from(UPLOAD_BUCKET).info(ref.path)
    if (metadata.error || Number(metadata.data?.size) !== ref.size) throw new Error('The upload is incomplete. Retry with your saved file.')
    const result = await supabaseAdmin.storage.from(UPLOAD_BUCKET).download(ref.path)
    if (result.error || !result.data) throw new Error('Your uploaded file could not be loaded. Retry the request.')
    const bytes = await result.data.arrayBuffer()
    if (bytes.byteLength !== ref.size || createHash('sha256').update(Buffer.from(bytes)).digest('hex') !== ref.sha256) throw new Error('The uploaded bytes do not match your file. Upload it again.')
    form.append(field, new File([bytes], ref.name, { type: ref.type }))
  }
  return form
}

/** Large editor/preview results bypass the function response body too. */
export async function fileResponse(bytes: Uint8Array, contentType: string): Promise<Response> {
  if (!isCloudDeployment()) return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': contentType, 'Cache-Control': 'private, no-store' } })
  const path = 'responses/' + randomUUID()
  const uploaded = await supabaseAdmin.storage.from(DERIVED_BUCKET).upload(path, bytes, { contentType, upsert: false })
  if (uploaded.error) throw new Error('The preview could not be saved. Please retry.')
  const signed = await supabaseAdmin.storage.from(DERIVED_BUCKET).createSignedUrl(path, 120)
  if (signed.error || !signed.data) throw new Error('The preview download could not be prepared.')
  return Response.json({ downloadUrl: signed.data.signedUrl }, { headers: { 'X-Kiosk-Download': '1', 'Cache-Control': 'private, no-store' } })
}

export function isSameOrigin(request: Request) {
  try {
    const origin = request.headers.get('origin')
    const host = request.headers.get('host')
    // Next can use an internal hostname/protocol in request.url behind a proxy.
    return !!origin && !!host && ['http:', 'https:'].includes(new URL(origin).protocol) && new URL(origin).host === host
  } catch { return false }
}
