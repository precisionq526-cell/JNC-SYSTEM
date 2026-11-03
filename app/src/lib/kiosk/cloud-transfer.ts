'use client'
import { createClient } from '@supabase/supabase-js'
import type { UploadReference } from '@/lib/server/upload-proof'

const staged = new WeakMap<File, Promise<UploadReference>>()
let sessionReady: Promise<void> | undefined
const cloud = () => process.env.NEXT_PUBLIC_KIOSK_CLOUD === '1'
async function ensureSession() {
  sessionReady ??= fetch('/api/order/uploads', { cache: 'no-store' }).then(async response => {
    if (!response.ok) throw new Error('Online uploads are unavailable. Keep your files and retry.')
  }).catch(error => { sessionReady = undefined; throw error })
  return sessionReady
}
async function stageFile(file: File): Promise<UploadReference> {
  const existing = staged.get(file)
  if (existing) {
    const ref = await existing
    if (ref.expires > Date.now() + 60000) return ref
    staged.delete(file)
  }
  const promise = (async () => {
    await ensureSession()
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    const sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
    const response = await fetch('/api/order/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name, type: file.type, size: file.size, sha256 }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'The upload could not be started.')
    const storage = createClient(result.url, result.anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
    const uploaded = await storage.storage.from(result.bucket).uploadToSignedUrl(result.ref.path, result.token, file, { contentType: file.type || 'application/octet-stream' })
    if (uploaded.error) throw new Error('File upload failed. Keep your file and retry.')
    return result.ref as UploadReference
  })()
  staged.set(file, promise)
  void promise.catch(() => { if (staged.get(file) === promise) staged.delete(file) })
  return promise
}

/** Keep local/offline form submission intact; cloud requests send small manifests. */
export async function prepareOrderForm(form: FormData): Promise<FormData> {
  if (!cloud()) return form
  const result = new FormData(), refs: { field: string; ref: UploadReference }[] = []
  for (const [field, value] of form.entries()) {
    if (value instanceof File) refs.push({ field, ref: await stageFile(value) })
    else result.append(field, value)
  }
  if (refs.length) result.set('__uploads', JSON.stringify(refs))
  return result
}
export async function resolveFileResponse(response: Response): Promise<Response> {
  if (!response.ok || response.headers.get('X-Kiosk-Download') !== '1') return response
  const result = await response.json()
  const downloaded = await fetch(result.downloadUrl, { cache: 'no-store' })
  if (!downloaded.ok) throw new Error('The preview download expired. Please retry.')
  return downloaded
}
