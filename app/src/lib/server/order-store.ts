import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { localDatabase } from '@/lib/sop/local-store'
import { isCloudDeployment, sharedOrdersEnabled } from './deployment'

export async function savePrintQuote(id: string, payload: unknown, expiresAt: string) {
  if (!isCloudDeployment()) localDatabase().prepare('INSERT INTO quotes VALUES(?,?,?)').run(id, JSON.stringify(payload), expiresAt)
  if (sharedOrdersEnabled()) {
    try {
      const saved = await supabaseAdmin.from('cloud_order_quotes').upsert({ id, payload, expires_at: expiresAt })
      if (saved.error) throw new Error('The print quote could not be saved. Contact the shop and retry.')
    } catch (error) {
      if (isCloudDeployment()) throw error
      // The shop can accept an offline request against its verified local quote.
    }
  }
}
export async function readPrintQuote(id: string): Promise<{ payload: string; expires_at: string } | null> {
  if (!isCloudDeployment()) {
    const row = localDatabase().prepare('SELECT payload,expires_at FROM quotes WHERE id=?').get(id)
    if (row) return { payload: String(row.payload), expires_at: String(row.expires_at) }
  }
  if (sharedOrdersEnabled()) {
    const result = await supabaseAdmin.from('cloud_order_quotes').select('payload,expires_at').eq('id', id).maybeSingle()
    if (result.error) throw new Error('Your quote could not be verified. Reconnect and retry.')
    return result.data ? { payload: JSON.stringify(result.data.payload), expires_at: result.data.expires_at } : null
  }
  return null
}
