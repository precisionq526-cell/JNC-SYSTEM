import { computeGGCMetrics, sampleMoments } from './ggc-model'

export interface TimingSample {
  totalMinutes: number
  printedPages: number
}

export function computeTandemMetrics(input: {
  arrivalIntervals: number[]
  timings: TimingSample[]
  activeAdmins: number
  activePrinters: number
  pagesPerMinute: number | null
}) {
  const arrivals = sampleMoments(input.arrivalIntervals)
  const arrivalRatePerMinute = arrivals.mean > 0 ? 1 / arrivals.mean : null
  const ppm = input.pagesPerMinute
  const perOrder = ppm && ppm > 0 ? input.timings.flatMap(row => {
    const print = row.printedPages / ppm
    const admin = row.totalMinutes - print
    return Number.isFinite(admin) && admin > 0 && Number.isFinite(print) && print > 0 ? [{ admin, print }] : []
  }) : []
  const admin = sampleMoments(perOrder.map(row => row.admin))
  const print = sampleMoments(perOrder.map(row => row.print))
  const phase = (averageServiceMinutes: number, serviceScv: number, serverCount: number, arrivalScv: number) =>
    arrivalRatePerMinute === null || !averageServiceMinutes ? null
      : computeGGCMetrics({ arrivalRatePerMinute, averageServiceMinutes, serviceScv, serverCount, arrivalScv })
  const adminPhase = phase(admin.mean, admin.scv, input.activeAdmins, arrivals.scv)
  const rho = adminPhase?.utilization
  const departureScv = adminPhase?.isStable && rho != null
    ? (1 - rho ** 2) * arrivals.scv + rho ** 2 * admin.scv / input.activeAdmins : null
  const printerPhase = phase(print.mean, print.scv, input.activePrinters, departureScv ?? 0)
  const adminWaitMinutes = adminPhase?.averageWaitQueueMinutes ?? null
  const printWaitMinutes = departureScv == null ? null : printerPhase?.averageWaitQueueMinutes ?? null
  const averageWaitQueueMinutes = adminWaitMinutes == null || printWaitMinutes == null ? null : adminWaitMinutes + printWaitMinutes
  const averageServiceMinutes = perOrder.length ? admin.mean + print.mean : null
  const averageSystemMinutes = averageWaitQueueMinutes == null || averageServiceMinutes == null ? null : averageWaitQueueMinutes + averageServiceMinutes
  const waitingBurdenRatio = averageWaitQueueMinutes == null || averageSystemMinutes == null ? null : averageWaitQueueMinutes / averageSystemMinutes
  return {
    arrivalRatePerMinute, arrivalScv: arrivals.count ? arrivals.scv : null, arrivalSampleCount: arrivals.count,
    serviceSampleCount: perOrder.length, activeAdmins: input.activeAdmins, activePrinters: input.activePrinters,
    pagesPerMinute: ppm, adminRate: admin.mean > 0 ? 1 / admin.mean : null, printerRate: print.mean > 0 ? 1 / print.mean : null,
    adminUtilization: adminPhase?.utilization ?? null, printerUtilization: printerPhase?.utilization ?? null,
    departureScv, adminWaitMinutes, printWaitMinutes, averageWaitQueueMinutes, averageServiceMinutes, averageSystemMinutes,
    averageQueueLength: averageWaitQueueMinutes == null || arrivalRatePerMinute == null ? null : arrivalRatePerMinute * averageWaitQueueMinutes,
    averageSystemLength: averageSystemMinutes == null || arrivalRatePerMinute == null ? null : arrivalRatePerMinute * averageSystemMinutes,
    waitingBurdenRatio, serviceTimeProportion: waitingBurdenRatio == null ? null : 1 - waitingBurdenRatio,
  }
}

export type TandemMetrics = ReturnType<typeof computeTandemMetrics>

export function walkInPickupEstimate(now: number, metrics: Pick<TandemMetrics, 'averageWaitQueueMinutes' | 'averageServiceMinutes'>, startedAt?: string | null) {
  const { averageWaitQueueMinutes: wait, averageServiceMinutes: service } = metrics
  if (wait == null || service == null) return null
  const started = Date.parse(startedAt ?? '')
  const base = Number.isFinite(started) ? started : now
  const minutes = Number.isFinite(started) ? service : wait + service
  const pickup = new Date(base + (minutes + 2) * 60_000)
  return Number.isFinite(pickup.getTime()) ? pickup.toISOString() : null
}

const HOUR = 3_600_000

export function hourlyTraffic(timestamps: string[], now: number) {
  // Manila's whole-hour offset means these UTC buckets share its hour boundaries.
  const currentHour = Math.floor(now / HOUR)
  const groups = new Map<number, number[]>()
  for (const timestamp of timestamps) {
    const time = Date.parse(timestamp)
    if (!Number.isFinite(time) || time > now) continue
    const hour = Math.floor(time / HOUR)
    const group = groups.get(hour) ?? []
    group.push(time)
    groups.set(hour, group)
  }
  const index = (values: number[]) => {
    if (values.length < 2) return null
    const elapsed = (Math.max(...values) - Math.min(...values)) / 60_000
    return elapsed > 0 ? values.length * (values.length - 1) / elapsed : null
  }
  const history = [...groups].flatMap(([hour, values]) => {
    const value = hour < currentHour ? index(values) : null
    return value == null ? [] : [value]
  })
  const baseline = sampleMoments(history)
  const current = groups.get(currentHour) ?? []
  const value = current.length === 0 ? 0 : index(current)
  const threshold = baseline.count >= 2 ? baseline.mean + Math.sqrt(baseline.variance * (baseline.count - 1) / baseline.count) : null
  return { value, threshold, classification: value == null || threshold == null ? 'unknown' : value <= threshold ? 'non-peak' : 'peak' } as const
}

export type HourlyTraffic = ReturnType<typeof hourlyTraffic>
