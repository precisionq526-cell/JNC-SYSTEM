import 'server-only'
import { createHash } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { DERIVED_BUCKET } from '@/lib/server/upload-proof'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isCloudDeployment } from '@/lib/server/deployment'

export interface PreparedPdf { bucket: string; path: string; sha256: string; sourceSha256: string; renderKey: string }
export function renderOptionsKey(options: Record<string, unknown>) {
  return createHash('sha256').update(JSON.stringify([
    options['Paper Size'] ?? 'A4', options['Photo Size'] ?? null, options['Print margin (mm)'] ?? 0, options['Page layout'] ?? null,
  ])).digest('hex')
}
export async function savePreparedPdf(quoteId: string, index: number, pdf: Buffer, sourceSha256: string, options: Record<string, unknown>): Promise<PreparedPdf> {
  const sha256 = createHash('sha256').update(pdf).digest('hex'), path = 'print/' + quoteId + '/' + index + '-' + sha256 + '.pdf'
  const saved = await supabaseAdmin.storage.from(DERIVED_BUCKET).upload(path, pdf, { contentType: 'application/pdf', upsert: false })
  if (saved.error) throw new Error('The print-ready document could not be saved. Retry your quote.')
  return { bucket: DERIVED_BUCKET, path, sha256, sourceSha256, renderKey: renderOptionsKey(options) }
}
export async function readPreparedPdf(value: unknown, source: Buffer, options: Record<string, unknown>): Promise<Buffer | null> {
  if (!value) return null
  const ref = value as PreparedPdf
  if (ref.bucket !== DERIVED_BUCKET || !/^print\/[a-f0-9-]{36}\/\d+-[a-f0-9]{64}\.pdf$/.test(ref.path)
    || !/^[a-f0-9]{64}$/.test(ref.sha256) || ref.sourceSha256 !== createHash('sha256').update(source).digest('hex')
    || ref.renderKey !== renderOptionsKey(options)) throw new Error('The saved print PDF does not match this file and layout. Refresh the order before printing.')
  if (!isCloudDeployment()) {
    const root = path.resolve(process.env.KIOSK_LOCAL_PATH || 'C:\\KioskFiles'), candidate = path.join(root, 'prepared-pdfs', ref.sha256 + '.pdf')
    try {
      const relative = path.relative(await fs.realpath(root), await fs.realpath(candidate))
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
        const local = await fs.readFile(candidate)
        if (createHash('sha256').update(local).digest('hex') === ref.sha256) return local
      }
    } catch { /* The file sync worker retains this PDF for offline use. */ }
  }
  const result = await supabaseAdmin.storage.from(DERIVED_BUCKET).download(ref.path)
  if (result.error || !result.data) throw new Error('The quoted print PDF is unavailable. Reconnect before printing; do not substitute a different rendering.')
  const pdf = Buffer.from(await result.data.arrayBuffer())
  if (createHash('sha256').update(pdf).digest('hex') !== ref.sha256) throw new Error('The saved print PDF failed verification.')
  return pdf
}
