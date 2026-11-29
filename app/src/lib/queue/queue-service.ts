import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { interArrivalMinutes, sampleMoments } from './ggc-model'
import { computeTandemMetrics, hourlyTraffic } from './tandem-model'
import { loadQueueResources } from './queue-resources'
import { loadWalkInArrivals, SCHEDULED_FILTER } from './walk-in-arrivals'
import { pickupDeadline, planQueue, type DispatchSettings, type SchedulingJob } from './scheduling'
import { relationList, firstRelation } from '@/lib/supabase/relations'
import { ticketIsHeld } from '@/lib/sop/workflow'
import { loadSopSettings } from '@/lib/sop/settings-server'
import { parsePrintPages } from '@/lib/kiosk/print-options'

export interface QueueSettings extends DispatchSettings { isConfigured: boolean }

export async function loadQueueSettings(): Promise<QueueSettings> {
  const { data, error } = await supabaseAdmin.from('queue_settings').select('*').eq('id', 1).single()
  if (['PGRST205', '42P01', 'PGRST116'].includes(error?.code ?? '')) {
    return { activeServers: 0, atcLookahead: 2, pagePenalty: 0, maxWaitMinutes: 60, isConfigured: false }
  }
  if (error || !data) throw new Error('Queue connection unavailable. Check the Supabase project and try again.')
  const sop=await loadSopSettings()
  return { activeServers: data.active_servers, atcLookahead: Number(data.atc_lookahead), pagePenalty: Number(data.page_penalty), maxWaitMinutes: Number(data.max_wait_minutes), isConfigured: true,dispatchMode:sop.policy.dispatchMode,completionBufferMinutes:sop.policy.completionBufferMinutes,
    laneAlgorithms: { 'walk-in': 'fifo', schedule: !data.scheduled_algorithm || data.scheduled_algorithm === 'id' ? 'dispatch' : data.scheduled_algorithm } }
}

function printedPageCount(order: {
  pricing_quote?: { pages?: unknown[]; copies?: number } | null
  service_options: Record<string, unknown>
  order_files?: { page_count: number | null }[] | null
}) {
  const quote = order.pricing_quote
  if (quote && Array.isArray(quote.pages) && Number.isInteger(quote.copies) && quote.copies! > 0) return quote.pages.length * quote.copies!
  const files = order.order_files
  if (!files?.length || files.some(file => !file.page_count || file.page_count < 1)) return null
  try {
    const selected = files.reduce((sum, file) => sum + (parsePrintPages(order.service_options['Pages to print'] ?? 'All', file.page_count!)?.length ?? file.page_count!), 0)
    return selected * Math.max(1, Number(order.service_options.Copies) || 1)
  } catch { return null }
}

export function schedulingJob(order: {
  id: string; order_number?: string; created_at: string; estimated_duration_minutes: number | null; service_options: Record<string, unknown>
  status: string; started_at: string | null; is_rush?: boolean; order_files?: { page_count: number | null }[] | null; setup_duration_minutes?:number;ticket_released_at?:string|null
  pricing_quote?: { pages?: unknown[]; copies?: number } | null
}): SchedulingJob {
  if (!order.estimated_duration_minutes || order.estimated_duration_minutes <= 0) throw new Error('An active order has no valid processing duration. Correct its service configuration before planning the queue.')
  return { id: order.id, orderNumber: order.order_number, submittedAt: order.created_at, workflowTasks: order.service_options['Workflow tasks'], createdAt: order.ticket_released_at ?? order.created_at, serviceMinutes: Number(order.estimated_duration_minutes),setupMinutes:Number(order.setup_duration_minutes ?? 0),
    dueAt: pickupDeadline(order.service_options), pageCount: printedPageCount(order),
    weight: 1, status: order.status, startedAt: order.started_at }
}

export async function loadQueueSnapshot(lane: 'all' | 'walk-in' | 'schedule' = 'all') {
  const settings = await loadQueueSettings()
  const now = Date.now()
  let activeQuery = supabaseAdmin.from('orders').select('*, services(name, slug), queue_entries(queue_number, position, wait_time_minutes, estimated_wait_minutes, status), order_files(id, file_name, page_count, asset_classification)')
    .in('status', ['pending', 'queued', 'processing','finishing']).order('created_at').limit(2000)
  const completedQuery = supabaseAdmin.from('orders').select('id, order_number, source, service_options, created_at, started_at, completed_at, pricing_quote, order_files(page_count)')
    .in('status', ['completed','collected']).gte('completed_at', new Date(now - 7 * 24 * 60 * 60_000).toISOString()).order('completed_at', { ascending: false }).limit(500)
    .not('service_options', 'cs', SCHEDULED_FILTER)
  // Scope before sample limits: a large Scheduled backlog cannot hide Walk-in timing samples.
  if (lane === 'schedule') {
    activeQuery = activeQuery.contains('service_options', { 'Transaction Type': 'schedule' })
  } else if (lane === 'walk-in') {
    activeQuery = activeQuery.not('service_options', 'cs', SCHEDULED_FILTER)
  }
  const [{ data: orders, error: ordersError }, { data: completed, error: completedError }, arrivals, resources] = await Promise.all([
    activeQuery, completedQuery, loadWalkInArrivals(now).catch(() => null), loadQueueResources().catch(() => null),
  ])
  if (ordersError || completedError) throw new Error('Queue data unavailable. Check the Supabase connection and queue migration.')
  if ((orders?.length ?? 0) === 2000) throw new Error('Queue exceeds the planning limit. Contact the administrator before processing more orders.')
  const inLane = (row: { service_options: Record<string, unknown> }) => lane === 'all' || (lane === 'schedule' ? row.service_options['Transaction Type'] === 'schedule' : row.service_options['Transaction Type'] !== 'schedule')
  const recent = (arrivals ?? []).filter(timestamp => Date.parse(timestamp) >= now - 3_600_000)
  const observations = (completed ?? []).filter(row => row.service_options?.['Transaction Type'] !== 'schedule').flatMap(row => {
    const arrival = Date.parse(row.created_at), start = Date.parse(row.started_at ?? ''), end = Date.parse(row.completed_at ?? '')
    if (![arrival, start, end].every(Number.isFinite) || start < arrival || end <= start) return []
    return [{ orderNumber: row.order_number, source: row.source, arrivalAt: row.created_at, startedAt: row.started_at!, completedAt: row.completed_at!,
      waitMinutes: (start - arrival) / 60_000, serviceMinutes: (end - start) / 60_000, totalMinutes: (end - arrival) / 60_000,
      printedPages: printedPageCount(row) }]
  })
  const metrics = computeTandemMetrics({
    arrivalIntervals: interArrivalMinutes(recent),
    timings: observations.flatMap(row => row.printedPages == null ? [] : [{ totalMinutes: row.serviceMinutes, printedPages: row.printedPages }]),
    activeAdmins: resources?.activeAdmins ?? 0, activePrinters: resources?.activePrinters ?? 0,
    pagesPerMinute: resources?.pagesPerMinute ?? null,
  })
  const normalizedOrders = (orders ?? []).filter(order=>!ticketIsHeld(order) && inLane(order)).map(order => ({...order,services:firstRelation(order.services),queue_entries:relationList(order.queue_entries)}))
  const plan = planQueue(normalizedOrders.map(schedulingJob), settings, now)
  const meanWait = sampleMoments(observations.map(row => row.waitMinutes)).mean
  const meanTotal = sampleMoments(observations.map(row => row.totalMinutes)).mean
  return { orders: normalizedOrders, settings, metrics, traffic: hourlyTraffic(arrivals ?? [], now), plan, observations, updatedAt: new Date(now).toISOString(),
    empiricalWaitingBurdenRatio: meanTotal > 0 ? meanWait / meanTotal : null }
}
