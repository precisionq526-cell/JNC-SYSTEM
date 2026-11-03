import { completePrintedOrderAction } from '@/lib/actions/print-workflow'

export const runtime = 'nodejs'
export async function POST(request: Request) {
  const origin = request.headers.get('origin'), host = request.headers.get('host')
  try { if (!origin || new URL(origin).host !== host) return Response.json({ ok: false, error: 'Use the dashboard to confirm completion.' }, { status: 403 }) }
  catch { return Response.json({ ok: false, error: 'Invalid request origin.' }, { status: 403 }) }
  try {
    const input = await request.json()
    const result = await completePrintedOrderAction(input.orderId, input.confirmed, input.note ?? '')
    return Response.json(result, { status: result.ok ? 200 : 422 })
  } catch { return Response.json({ ok: false, error: 'Completion could not be recorded. Refresh the order before retrying.' }, { status: 500 }) }
}
