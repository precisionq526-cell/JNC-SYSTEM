'use server'
import { requireAdmin } from '@/lib/admin/require-admin'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { isUuid } from '@/lib/utils/uuid'
import { historyRecordSchema, historyEditSchema, parseHistoryImport, type HistoryRecord } from '@/lib/admin/history-record'

async function historyRows(search: string, offset: number, limit: number) {
  const result = await supabaseAdmin.rpc('list_order_history', { p_search: search, p_offset: offset, p_limit: limit })
  if (result.error?.code !== 'PGRST202') return { ...result, setupPending: false }
  // Read-only compatibility while the additive database upgrade awaits application.
  let query = supabaseAdmin.from('orders').select('*').in('status', ['completed', 'collected', 'cancelled', 'failed'])
  if (search) query = isUuid(search) ? query.eq('id', search) : query.ilike('order_number', '%' + search.replace(/[\\%_]/g, '\\$&') + '%')
  const legacy = await query.order('created_at', { ascending: false }).order('id').range(offset, offset + limit - 1)
  return { ...legacy, setupPending: true }
}

export async function getHistoryPageAction(search = '', page = 0) {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  if (typeof search !== 'string' || search.length > 100 || !Number.isInteger(page) || page < 0 || page > 100000) return { ok: false as const, error: 'Invalid history search or page.' }
  const result = await historyRows(search, page * 40, 41)
  if (result.error) return { ok: false as const, error: result.error.code === 'PGRST202' ? 'Apply 20261027_verified_print_workflow.sql to enable history management.' : 'History could not be loaded. Retry when the database reconnects.' }
  return { ok: true as const, data: { rows: (result.data ?? []).slice(0, 40) as HistoryRecord[], hasMore: (result.data?.length ?? 0) > 40, setupPending: result.setupPending } }
}
export async function importOrderHistoryAction(text: string) {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  try {
    const records = parseHistoryImport(text)
    const result = await supabaseAdmin.rpc('manage_order_history', { p_action: 'import', p_actor_id: auth.userId, p_payload: records })
    if (result.error) throw new Error(result.error.message)
    return { ok: true as const, count: Number(result.data) }
  } catch (error) { return { ok: false as const, error: error instanceof Error ? error.message : 'Invalid history file. No records were imported.' } }
}
export async function editOrderHistoryAction(id: string, input: unknown) {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  const parsed = historyEditSchema.safeParse(input)
  if (!isUuid(id) || !parsed.success) return { ok: false as const, error: 'Check the customer details and notes. Completion and payment fields cannot be edited.' }
  const payload = Object.fromEntries(Object.entries(parsed.data).map(([key, value]) => [key, value === '' ? null : value]))
  const result = await supabaseAdmin.rpc('manage_order_history', { p_action: 'edit', p_actor_id: auth.userId, p_id: id, p_payload: payload })
  return result.error ? { ok: false as const, error: result.error.message } : { ok: true as const }
}
export async function archiveOrderHistoryAction(id: string) {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  if (!isUuid(id)) return { ok: false as const, error: 'Invalid history record.' }
  const result = await supabaseAdmin.rpc('manage_order_history', { p_action: 'archive', p_actor_id: auth.userId, p_id: id })
  return result.error ? { ok: false as const, error: result.error.message } : { ok: true as const }
}
export async function exportOrderHistoryAction(search = '') {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  if (typeof search !== 'string' || search.length > 100) return { ok: false as const, error: 'Invalid history filter.' }
  const records: HistoryRecord[] = []
  for (let offset = 0; offset <= 10000; offset += 500) {
    const result = await historyRows(search, offset, 500)
    if (result.error) return { ok: false as const, error: 'Export was interrupted. No partial file was downloaded.' }
    if (offset === 10000 && result.data?.length) return { ok: false as const, error: 'Narrow the Order ID search to export at most 10,000 records.' }
    // Select public history fields explicitly; private proof locations and ticket secrets stay on the server.
    for (const row of result.data ?? []) {
      const fields = Object.fromEntries(Object.keys(historyRecordSchema.shape).map(key => [key, row[key]]))
      records.push(fields as HistoryRecord)
    }
    if ((result.data?.length ?? 0) < 500) break
  }
  return { ok: true as const, records }
}
