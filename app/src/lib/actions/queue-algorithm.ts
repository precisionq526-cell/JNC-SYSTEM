'use server'
import { requireAdmin } from '@/lib/admin/require-admin'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { ORDER_SORTS, type OrderSort } from '@/lib/queue/order-sort'
export async function saveQueueAlgorithmAction(lane: 'walk-in' | 'schedule', algorithm: OrderSort) {
  const auth = await requireAdmin()
  if (!auth.ok) return auth
  if (lane !== 'schedule' || algorithm === 'id' || !ORDER_SORTS.some(([id]) => id === algorithm)) return { ok: false as const, error: 'Walk-ins use FIFO. Choose a scheduled queue method.' }
  const result = await supabaseAdmin.rpc('save_queue_algorithm', { p_lane: lane, p_algorithm: algorithm, p_actor_id: auth.userId })
  return result.error ? { ok: false as const, error: result.error.code === 'PGRST202' ? 'Apply the verified-print workflow migration before changing dispatch algorithms.' : result.error.message } : { ok: true as const }
}
