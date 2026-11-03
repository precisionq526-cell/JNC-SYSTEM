import 'server-only'
import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { DERIVED_BUCKET } from './upload-proof'
import { OFFICE_MIME } from '@/lib/editor/file-types'

let token: { value: string; until: number } | undefined
let refreshing: Promise<string> | undefined
export async function googleAccessToken(): Promise<string> {
  if (token && token.until > Date.now() + 60000) return token.value
  if (refreshing) return refreshing
  refreshing = (async () => {
    const client = process.env.GOOGLE_CONVERSION_CLIENT_ID, secret = process.env.GOOGLE_CONVERSION_CLIENT_SECRET, refresh = process.env.GOOGLE_CONVERSION_REFRESH_TOKEN
    if (!client || !secret || !refresh) throw new Error('Office previews are awaiting the shop Google account setup. Your original file is kept.')
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
      client_id: client, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token',
    }), signal: AbortSignal.timeout(15000) })
    const result = await response.json()
    if (!response.ok || !result.access_token) throw new Error('The shop Google authorization needs reconnecting. Your original file is kept.')
    token = { value: result.access_token, until: Date.now() + Number(result.expires_in || 3600) * 1000 }
    return token.value
  })()
  try { return await refreshing } finally { refreshing = undefined }
}

/** Convert a copy, retain the editable Office source, and cache the PDF by content. */
export async function googleOfficePdf(file: File): Promise<Buffer> {
  const extension = file.name.toLowerCase().split('.').pop()
  const mime = ({ docx: 'application/vnd.google-apps.document', xlsx: 'application/vnd.google-apps.spreadsheet', pptx: 'application/vnd.google-apps.presentation' } as Record<string, string>)[extension || '']
  if (!mime || file.size < 1 || file.size > 200 * 1024 * 1024) throw new Error('Choose a supported Word, Excel or PowerPoint file up to 200 MB.')
  const sourceMime = OFFICE_MIME[extension as keyof typeof OFFICE_MIME]
  const bytes = Buffer.from(await file.arrayBuffer())
  const hash = createHash('sha256').update(bytes).digest('hex'), path = 'office/google-v1/' + hash + '.pdf'
  const cached = await supabaseAdmin.storage.from(DERIVED_BUCKET).download(path)
  if (cached.data && !cached.error) return Buffer.from(await cached.data.arrayBuffer())
  const zip = await JSZip.loadAsync(bytes)
  const parts = Object.values(zip.files)
  if (parts.length > 5000 || parts.some(part => /vbaProject|embeddings\/|externalLinks\/|connections\.xml/i.test(part.name))) throw new Error('Export this document to PDF first. Embedded programs or connections cannot be previewed here.')
  const access = await googleAccessToken(), authorization = { Authorization: 'Bearer ' + access }
  const start = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
    method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json', 'X-Upload-Content-Length': String(bytes.length), 'X-Upload-Content-Type': sourceMime },
    body: JSON.stringify({ name: 'jnc-' + hash, mimeType: mime, appProperties: { jncConversion: 'true' } }), signal: AbortSignal.timeout(20000),
  })
  const location = start.headers.get('location')
  if (!start.ok || !location || new URL(location).origin !== 'https://www.googleapis.com') throw new Error('Google could not start this document conversion. Check its file limits and the shop account.')
  const upload = await fetch(location, { method: 'PUT', headers: { ...authorization, 'Content-Type': sourceMime }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(90000) })
  if (!upload.ok) throw new Error('Google could not import this document. Try a PDF exported from your Office application.')
  const imported = await upload.json()
  if (typeof imported.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(imported.id)) throw new Error('Google did not confirm this document conversion.')
  try {
    let response: Response | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      response = await fetch('https://www.googleapis.com/drive/v3/files/' + imported.id + '/export?mimeType=application%2Fpdf', { headers: authorization, signal: AbortSignal.timeout(60000) })
      if (response.ok || ![404, 429, 500, 503].includes(response.status)) break
      await response.body?.cancel()
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 1000))
    }
    if (!response?.ok) throw new Error('Google could not export this PDF. Standard Google PDF exports must fit within 10 MB. Upload a PDF version if this continues.')
    const pdf = Buffer.from(await response.arrayBuffer())
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Google did not return a valid PDF preview.')
    const saved = await supabaseAdmin.storage.from(DERIVED_BUCKET).upload(path, pdf, { contentType: 'application/pdf', upsert: false })
    if (saved.error) {
      const existing = await supabaseAdmin.storage.from(DERIVED_BUCKET).info(path)
      if (existing.error || !existing.data) throw new Error('The converted preview could not be saved. Please retry.')
    }
    // A concurrent conversion may win. Always use the saved bytes for consistent pricing.
    const canonical = await supabaseAdmin.storage.from(DERIVED_BUCKET).download(path)
    if (canonical.error || !canonical.data) throw new Error('The converted preview could not be loaded.')
    return Buffer.from(await canonical.data.arrayBuffer())
  } finally {
    await fetch('https://www.googleapis.com/drive/v3/files/' + imported.id, { method: 'DELETE', headers: authorization, signal: AbortSignal.timeout(10000) }).catch(() => {})
  }
}

/** Recover temporary Google copies if an invocation ended before its finally block. */
export async function cleanupGoogleCopies() {
  if (!process.env.GOOGLE_CONVERSION_REFRESH_TOKEN) return
  const authorization = { Authorization: 'Bearer ' + await googleAccessToken() }
  const query = "trashed = false and appProperties has { key='jncConversion' and value='true' } and createdTime < '" + new Date(Date.now() - 86400000).toISOString() + "'"
  const response = await fetch('https://www.googleapis.com/drive/v3/files?' + new URLSearchParams({ q: query, fields: 'files(id)', pageSize: '100' }), { headers: authorization, signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error('Google temporary file cleanup could not run.')
  const result = await response.json()
  for (const file of result.files || []) {
    const deleted = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(file.id), { method: 'DELETE', headers: authorization, signal: AbortSignal.timeout(10000) })
    if (!deleted.ok && deleted.status !== 404) throw new Error('Google temporary file cleanup is incomplete.')
  }
}
