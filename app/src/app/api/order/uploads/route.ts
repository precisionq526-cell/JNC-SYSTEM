import { cookies } from 'next/headers'
import { createHash, randomUUID } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { getSupabaseAnonKey, getSupabaseUrl } from '@/lib/supabase/config'
import { getFileEditorKind } from '@/lib/editor/file-types'
import { isCloudDeployment } from '@/lib/server/deployment'
import { isSameOrigin, UPLOAD_COOKIE } from '@/lib/server/cloud-files'
import { MAX_ORDER_BYTES, readSession, signSession, signUpload, UPLOAD_BUCKET } from '@/lib/server/upload-proof'

export const runtime = 'nodejs'
export async function GET(request: Request) {
  if (!isCloudDeployment()) return Response.json({ cloud: false })
  if (request.headers.get('sec-fetch-site') === 'cross-site') return new Response(null, { status: 403 })
  try {
    const jar = await cookies()
    if (!readSession(jar.get(UPLOAD_COOKIE)?.value)) jar.set(UPLOAD_COOKIE, signSession(randomUUID()), { httpOnly: true,
      secure: process.env.VERCEL === '1' || new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https',
      sameSite: 'lax', path: '/', maxAge: 86400 })
    return Response.json({ cloud: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch { return Response.json({ error: 'Online upload setup is incomplete.' }, { status: 503 }) }
}
export async function POST(request: Request) {
  if (!isCloudDeployment() || !isSameOrigin(request)) return new Response(null, { status: 403 })
  try {
    const session = readSession((await cookies()).get(UPLOAD_COOKIE)?.value)
    if (!session) return Response.json({ error: 'Reload this page before uploading.' }, { status: 401 })
    if (Number(request.headers.get('content-length')) > 4000) throw new Error('Invalid upload metadata.')
    const raw = await request.text()
    if (raw.length > 4000) throw new Error('Invalid upload metadata.')
    const input = JSON.parse(raw)
    if (typeof input.name !== 'string' || input.name.length < 1 || input.name.length > 255 || !getFileEditorKind(input.name)
      || typeof input.type !== 'string' || input.type.length > 150 || !Number.isSafeInteger(input.size) || input.size < 1
      || input.size > MAX_ORDER_BYTES || !/^[a-f0-9]{64}$/.test(input.sha256)) throw new Error('Choose a supported file up to 200 MB.')
    const ip = request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for')?.split(',')[0] || session
    const quota = await supabaseAdmin.rpc('reserve_cloud_upload', { p_session: session, p_ip_hash: createHash('sha256').update(ip).digest('hex'), p_size: input.size })
    if (quota.error) return Response.json({ error: 'Upload limit reached or upload setup unavailable. Please retry later.' }, { status: 429 })
    const path = session + '/' + randomUUID()
    const signed = await supabaseAdmin.storage.from(UPLOAD_BUCKET).createSignedUploadUrl(path)
    if (signed.error || !signed.data) throw new Error('The upload could not be prepared. Check the cloud storage setup.')
    const ref = signUpload({ path, name: input.name, type: input.type, size: input.size, sha256: input.sha256, session, expires: Date.now() + 3600_000 })
    return Response.json({ ref, token: signed.data.token, bucket: UPLOAD_BUCKET, url: getSupabaseUrl(), anonKey: getSupabaseAnonKey() }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Upload unavailable.' }, { status: 400 }) }
}
