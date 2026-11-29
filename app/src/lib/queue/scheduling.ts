import { sortOrders, ORDER_SORTS, type OrderSort } from './order-sort'

export interface SchedulingJob {
  orderNumber?: string
  submittedAt?: string
  workflowTasks?: unknown
  setupMinutes?: number
  id: string
  createdAt: string
  serviceMinutes: number
  dueAt: string | null
  pageCount: number | null
  weight: number
  status: string
  startedAt: string | null
}

export interface DispatchSettings {
  laneAlgorithms?: { 'walk-in': OrderSort; schedule: OrderSort }
  dispatchMode?: 'walkins-first' | 'deadline-aware'
  completionBufferMinutes?: number
  activeServers: number
  atcLookahead: number
  pagePenalty: number
  maxWaitMinutes: number
}

export interface PlannedJob {
  id: string
  position: number | null
  atcScore: number | null
  reason: string
  estimatedWaitMinutes: number | null
  estimatedCompletionMinutes: number | null
}

export function pickupDeadline(options: Record<string, unknown>): string | null {
  if (options['Transaction Type'] !== 'schedule') return null
  const explicit = options['Pickup At']
  if (typeof explicit === 'string' && Number.isFinite(Date.parse(explicit))) return new Date(explicit).toISOString()
  const date = options['Pickup Date'], time = options['Pickup Time']
  if (typeof date !== 'string' || typeof time !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null
  const timestamp = Date.parse(`${date}T${time}:00+08:00`)
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
}

/** SOP ATC-P: separate setup/print duration and a dimensionless print-duration penalty. */
export function atcPriority(job: SchedulingJob, now: number, meanPrintMinutes: number, settings: DispatchSettings): number {
  if (!job.dueAt) return 0
  const setup = Math.max(0, job.setupMinutes ?? 0)
  const duration = Math.max(0.1, job.serviceMinutes)
  const printDuration = Math.max(0.1, duration-setup)
  const slack = Math.max(0, (Date.parse(job.dueAt) - now) / 60_000 - duration)
  const meanPrint = Math.max(0.1, meanPrintMinutes)
  const density = (1 + printDuration / meanPrint) ** -settings.pagePenalty
  return job.weight / duration * Math.exp(-slack / (settings.atcLookahead * meanPrint)) * density
}

export function rankWaitingJobs(jobs: SchedulingJob[], settings: DispatchSettings, now: number) {
  const waiting = jobs.filter(job => job.status === 'pending' || job.status === 'queued')
  const chronological = (a: SchedulingJob, b: SchedulingJob) => Date.parse(a.submittedAt ?? a.createdAt) - Date.parse(b.submittedAt ?? b.createdAt) || a.id.localeCompare(b.id)
  const scheduled = waiting.filter(job => job.dueAt)
  const meanService = scheduled.length ? scheduled.reduce((sum, job) => sum + Math.max(.1,job.serviceMinutes-(job.setupMinutes ?? 0)), 0) / scheduled.length : 5
  const score = (job: SchedulingJob) => atcPriority(job, now, meanService, settings)
  const priority = (a: SchedulingJob, b: SchedulingJob) => score(b) - score(a) || chronological(a, b)
  const algorithm = settings.laneAlgorithms?.schedule ?? 'dispatch'
  const byId = new Map(scheduled.map(job => [job.id, job]))
  const ranked = algorithm === 'dispatch' ? scheduled.sort(priority)
    : sortOrders(scheduled.map(job => ({
      id: job.id, order_number: job.orderNumber ?? job.id, created_at: job.submittedAt ?? job.createdAt,
      estimated_duration_minutes: job.serviceMinutes, pickupAt: job.dueAt, service_options: {},
    })), algorithm, now).map(row => byId.get(row.id)!)
  const walkIns = waiting.filter(job => !job.dueAt).sort(chronological)
  return [...walkIns, ...ranked].map((job, index) => ({
    job, position: index + 1, atcScore: job.dueAt ? score(job) : null,
    reason: !job.dueAt ? 'Walk-in: first come, first served'
      : algorithm === 'dispatch' ? 'Scheduled ATC-P priority' : ORDER_SORTS.find(([id]) => id === algorithm)![1],
  }))
}

/** Finite backlog projection. Never add the statistical Wq to this workload again. */
export function planQueue(jobs: SchedulingJob[], settings: DispatchSettings, now = Date.now()): PlannedJob[] {
  if (![settings.activeServers, settings.atcLookahead, settings.pagePenalty, settings.maxWaitMinutes, settings.completionBufferMinutes ?? 0].every(Number.isFinite) || (settings.completionBufferMinutes ?? 0)<0 || !Number.isInteger(settings.activeServers) || settings.activeServers < 0 || settings.activeServers > 2
    || settings.atcLookahead <= 0 || settings.pagePenalty < 0 || settings.maxWaitMinutes <= 0) throw new Error('Invalid dispatch settings')
  if(jobs.some(job=>!Number.isFinite(job.serviceMinutes) || job.serviceMinutes<=0 || !Number.isFinite(job.setupMinutes ?? 0) || (job.setupMinutes ?? 0)<0 || (job.setupMinutes ?? 0)>=job.serviceMinutes))throw new Error('Invalid service or setup duration')
  const serving = jobs.filter(job => job.status === 'processing' || job.status === 'finishing')
  const ranked = rankWaitingJobs(jobs, settings, now)
  if (!settings.activeServers) return [
    ...serving.map(job => ({ id: job.id, position: null, atcScore: null, reason: 'Processing', estimatedWaitMinutes: 0, estimatedCompletionMinutes: null })),
    ...ranked.map(row => ({ id: row.job.id, position: row.position, atcScore: row.atcScore, reason: row.reason, estimatedWaitMinutes: null, estimatedCompletionMinutes: null })),
  ]
  const slots = Array<number>(Math.max(settings.activeServers, serving.length)).fill(0)
  const processing = serving.map((job, index) => {
    const elapsed = job.startedAt ? Math.max(0, (now - Date.parse(job.startedAt)) / 60_000) : 0
    // Once a duration is exceeded, the remaining time is unknown. Don't invent a one-minute promise.
    const remaining = job.startedAt && elapsed < job.serviceMinutes ? job.serviceMinutes - elapsed : Infinity
    slots[index] = remaining
    return { id: job.id, position: null, atcScore: null, reason: Number.isFinite(remaining) ? job.status==='finishing'?'Finishing':'Processing' : 'Processing time needs an update', estimatedWaitMinutes: 0, estimatedCompletionMinutes: Number.isFinite(remaining) ? Math.ceil(remaining+(settings.completionBufferMinutes ?? 0)) : null }
  })
  // Extra jobs already in progress drain first after a reduction in staff capacity.
  const available = slots.slice(0, settings.activeServers)
  for (const overflow of slots.slice(settings.activeServers)) {
    const slot = available.indexOf(Math.min(...available)); available[slot] += overflow
  }
  const waiting = ranked.map(row => {
    const slot = available.indexOf(Math.min(...available)), wait = available[slot]
    available[slot] += Math.max(0.1, row.job.serviceMinutes)
    return { id: row.job.id, position: row.position, atcScore: row.atcScore, reason: row.reason, estimatedWaitMinutes: Number.isFinite(wait) ? Math.ceil(wait) : null, estimatedCompletionMinutes: Number.isFinite(available[slot]) ? Math.ceil(available[slot]+(settings.completionBufferMinutes ?? 0)) : null }
  })
  return [...processing, ...waiting]
}
