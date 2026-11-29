import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'

export const manualSalesKey = (date: string) => 'offline-counter-sales:' + date

export async function loadDailySales(date: string, bounds: { start: string; end: string }) {
  const [manual, receipts] = await Promise.all([
    supabaseAdmin.from('cloud_order_settings').select('value').eq('key', manualSalesKey(date)).maybeSingle(),
    supabaseAdmin.from('audit_log').select('entity_id,metadata').eq('event_type', 'payment_approved')
      .gte('created_at', bounds.start).lt('created_at', bounds.end).order('created_at').order('id').limit(1000),
  ])
  if (manual.error || receipts.error || (receipts.data?.length ?? 0) >= 1000) return null
  const recorded = new Set<string>()
  const totals = { cash: 0, gcash: 0, maya: 0, other: 0 }
  for (const receipt of receipts.data ?? []) {
    if (!receipt.entity_id) return null
    if (recorded.has(receipt.entity_id)) continue
    const amount = Number(receipt.metadata?.amount)
    if (receipt.metadata?.amount == null || !Number.isFinite(amount) || amount < 0) return null
    const method = String(receipt.metadata?.method ?? '').toLowerCase()
    const bucket = method === 'cash' || method === 'gcash' || method === 'maya' ? method : method === 'paymaya' ? 'maya' : 'other'
    totals[bucket] += Math.round(amount * 100)
    recorded.add(receipt.entity_id)
  }
  const qmsSales = (totals.cash + totals.gcash + totals.maya + totals.other) / 100
  const manualSales = manual.data?.value?.amount
  const offlineSales = typeof manualSales === 'number' && Number.isFinite(manualSales) && manualSales >= 0 ? manualSales : null
  return { qmsSales, offlineSales, reconciledSales: offlineSales == null ? null : Math.round((qmsSales + offlineSales) * 100) / 100,
    cash: totals.cash / 100, gcash: totals.gcash / 100, maya: totals.maya / 100, other: totals.other / 100 }
}
