'use server'
import { requireAdmin } from '@/lib/admin/require-admin'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { isUuid } from '@/lib/utils/uuid'
import { queueOrderReady } from '@/lib/server/ticket-email'

export async function completePrintedOrderAction(orderId: string, confirmed: boolean, note = '') {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  if (!isUuid(orderId) || confirmed !== true || typeof note !== 'string' || note.length > 500) return { ok: false as const, error: 'Confirm that all ordered pages, copies and finishing work are complete.' }
  const result = await supabaseAdmin.rpc('complete_print_order_by_staff', { p_order_id: orderId, p_actor_id: auth.userId, p_confirmed: true, p_note: note.trim() })
  if (result.error) return { ok: false as const, error: result.error.code === 'PGRST202' ? 'Apply the included UPDATE DATABASE.sql in the shop database to enable completion.' : result.error.message }
  const saved = await supabaseAdmin.from('orders').select('status,completed_at').eq('id',orderId).maybeSingle()
  if (saved.error || !saved.data || !['completed','collected'].includes(saved.data.status)) return { ok: false as const, error: 'Completion was not confirmed by the database. Refresh this order and retry Mark order as done; do not print it again.' }
  // Persist and wake the email sender after authoritative completion. An SMTP
  // outage must not undo the finished order; the server also recovers new completions.
  if (saved.data.status === 'completed') try { await queueOrderReady(orderId) } catch { /* Background discovery retries notification enqueue. */ }
  return { ok: true as const, status: saved.data.status as 'completed' | 'collected', completedAt: saved.data.completed_at as string | null }
}

export async function verifyFinishingAction(orderId: string, operation: string) {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  if (!isUuid(orderId) || typeof operation !== 'string' || operation.length > 100) return { ok: false as const, error: 'Invalid finishing operation.' }
  const result = await supabaseAdmin.rpc('verify_order_finishing', { p_order_id: orderId, p_operation: operation, p_actor_id: auth.userId })
  return result.error ? { ok: false as const, error: result.error.message } : { ok: true as const }
}

export async function reopenPrintOrderAction(orderId: string, confirmed: boolean) {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  if (!isUuid(orderId) || confirmed !== true) return {ok:false as const,error:'Confirm that the physical output is still unfinished.'}
  const result = await supabaseAdmin.rpc('reopen_order_print_for_check',{p_order_id:orderId,p_actor_id:auth.userId,p_confirmed:true})
  if (result.error) return {ok:false as const,error:result.error.code==='PGRST202'?'Apply UPDATE DATABASE.sql (workflow version 6).':result.error.message}
  const saved = await supabaseAdmin.from('orders').select('status').eq('id',orderId).maybeSingle()
  return saved.error || !saved.data || !['processing','finishing'].includes(saved.data.status) ? {ok:false as const,error:'The Printing stage could not be confirmed. Refresh and retry.'} : {ok:true as const}
}
