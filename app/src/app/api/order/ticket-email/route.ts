import { isSameOrigin } from '@/lib/server/cloud-files'
import { isCloudDeployment } from '@/lib/server/deployment'
import { runCloudTicketEmails } from '@/lib/server/cloud-ticket-email'
import { isUuid } from '@/lib/utils/uuid'

export const runtime = 'nodejs'
export const maxDuration = 300
export async function POST(request: Request) {
  if (!isCloudDeployment() || !isSameOrigin(request)) return new Response(null, { status: 403 })
  try {
    const raw = await request.text()
    if (raw.length > 100) return new Response(null, { status: 400 })
    const { orderId } = JSON.parse(raw)
    if (!isUuid(orderId)) return new Response(null, { status: 400 })
    await runCloudTicketEmails(orderId)
    return Response.json({ ok: true })
  } catch { return Response.json({ error: 'Email delivery will retry from the saved queue.' }, { status: 503 }) }
}
