import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
let capability: { checkedAt: number; ready: boolean } | undefined
export async function verifiedPrintWorkflowReady() {
  if (capability && Date.now() - capability.checkedAt < 15000) return capability.ready
  try {
    const result = await supabaseAdmin.rpc('print_workflow_version').abortSignal(AbortSignal.timeout(7000))
    const ready = !result.error && Number(result.data) >= 1
    capability = { checkedAt: Date.now(), ready }; return ready
  } catch { return false }
}
