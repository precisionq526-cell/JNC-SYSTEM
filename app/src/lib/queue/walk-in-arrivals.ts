import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { hourlyTraffic } from './tandem-model'

export const SCHEDULED_FILTER = JSON.stringify({ 'Transaction Type': 'schedule' })
let cached: { expires: number; value: Promise<string[]> } | undefined

export function loadWalkInArrivals(now = Date.now()) {
  if (cached && cached.expires > now) return cached.value
  const value = readWalkInArrivals(now)
  cached = { expires: now + 15_000, value }
  void value.catch(() => { if (cached?.value === value) cached = undefined })
  return value
}

async function readWalkInArrivals(now: number) {
  const since = new Date(now - 7 * 86_400_000).toISOString()
  const arrivals: string[] = []
  for (let offset = 0; offset < 20_000; offset += 500) {
    const { data, error } = await supabaseAdmin.from('orders').select('created_at')
      .not('service_options', 'cs', SCHEDULED_FILTER).gte('created_at', since)
      .order('created_at').order('id').range(offset, offset + 499).abortSignal(AbortSignal.timeout(7000))
    if (error) throw new Error('Walk-in arrival history is unavailable.')
    arrivals.push(...(data ?? []).map(row => row.created_at))
    if ((data?.length ?? 0) < 500) return arrivals
  }
  throw new Error('The walk-in arrival history exceeds the calculation limit.')
}

export async function loadHourlyTraffic(now = Date.now()) {
  return hourlyTraffic(await loadWalkInArrivals(now), now)
}
