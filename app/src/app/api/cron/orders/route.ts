import { timingSafeEqual } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { runCloudTicketEmails } from '@/lib/server/cloud-ticket-email'
import { cleanupGoogleCopies } from '@/lib/server/google-conversion'

export const runtime = 'nodejs'
export const maxDuration = 300
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  const actual = Buffer.from(request.headers.get('authorization') || ''), expected = Buffer.from('Bearer ' + secret)
  if (!secret || secret.length < 32 || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return new Response(null, { status: 401 })
  try {
    await runCloudTicketEmails()
    const cleanup = await supabaseAdmin.rpc('cloud_files_to_clean')
    if (cleanup.error) throw new Error('Cloud file cleanup is unavailable.')
    for (const bucket of ['order-staging', 'order-derived']) {
      const paths = (cleanup.data ?? []).filter((row: { bucket: string }) => row.bucket === bucket).map((row: { path: string }) => row.path)
      if (paths.length) {
        const removed = await supabaseAdmin.storage.from(bucket).remove(paths)
        if (removed.error) throw new Error('Cloud file cleanup is incomplete.')
      }
    }
    const expired = await supabaseAdmin.from('cloud_order_quotes').delete().lt('expires_at', new Date(Date.now() - 86400000).toISOString())
    const usage = await supabaseAdmin.from('cloud_upload_usage').delete().lt('day', new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10))
    if (expired.error || usage.error) throw new Error('Cloud state cleanup is incomplete.')
    await cleanupGoogleCopies()
    return Response.json({ ok: true })
  } catch { return Response.json({ error: 'Cloud order maintenance needs attention.' }, { status: 503 }) }
}
