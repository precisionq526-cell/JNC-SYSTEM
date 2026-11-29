const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
// Load the production TypeScript model with the project's existing compiler.
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
}).outputText, filename)
const { computeGGCMetrics, sampleMoments, interArrivalMinutes, queueRefreshMilliseconds } = require('../src/lib/queue/ggc-model.ts')
const { computeMG1Metrics } = require('../src/lib/queue/mg1-model.ts')
const { pickupDeadline, atcPriority, rankWaitingJobs, planQueue } = require('../src/lib/queue/scheduling.ts')
const { computeTandemMetrics, hourlyTraffic, walkInPickupEstimate } = require('../src/lib/queue/tandem-model.ts')
const { sortOrders } = require('../src/lib/queue/order-sort.ts')
const input = { arrivalRatePerMinute: .1, averageServiceMinutes: 5, arrivalScv: 1, serviceScv: 1, serverCount: 1 }
const now = Date.parse('2026-09-29T02:00:00Z')
const settings = { activeServers: 1, atcLookahead: 2, pagePenalty: 0, maxWaitMinutes: 60 }
const job = (id, offset = 0, changes = {}) => ({ id, createdAt: new Date(now - 10 * 60_000 + offset * 60_000).toISOString(), serviceMinutes: 5, dueAt: null, pageCount: null, weight: 1, status: 'pending', startedAt: null, ...changes })
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)

test('single-server Poisson case agrees with Pollaczek-Khinchine', () => {
  const g = computeGGCMetrics({ ...input, serviceScv: 2 })
  const m = computeMG1Metrics({ arrivalRatePerMinute: .1, averageServiceMinutes: 5, secondMomentServiceMinutes: 75 })
  close(g.averageWaitQueueMinutes, m.averageWaitQueueMinutes)
})
test('known M/M/1 case and Little law', () => {
  const metric = computeGGCMetrics(input)
  close(metric.utilization, .5); close(metric.averageWaitQueueMinutes, 5)
  close(metric.averageSystemMinutes, 10); close(metric.averageQueueLength, .5); close(metric.averageSystemLength, 1)
  close(metric.waitingBurdenRatio, .5)
})
test('additional servers reduce wait and utilization', () => {
  const one = computeGGCMetrics(input), two = computeGGCMetrics({ ...input, serverCount: 2 })
  assert.ok(two.averageWaitQueueMinutes < one.averageWaitQueueMinutes); close(two.utilization, .25)
})
test('bursty arrivals and variable service increase expected wait', () => {
  const base = computeGGCMetrics(input)
  close(computeGGCMetrics({ ...input, arrivalScv: 3 }).averageWaitQueueMinutes, base.averageWaitQueueMinutes * 2)
  close(computeGGCMetrics({ ...input, serviceScv: 3 }).averageWaitQueueMinutes, base.averageWaitQueueMinutes * 2)
})
test('zero staff and overload never produce finite stationary waits', () => {
  for (const changes of [{ serverCount: 0 }, { arrivalRatePerMinute: .2 }, { arrivalRatePerMinute: .3 }]) {
    const metric = computeGGCMetrics({ ...input, ...changes }); assert.equal(metric.isStable, false); assert.equal(metric.averageWaitQueueMinutes, null)
  }
})
test('empty and deterministic queues have zero expected waiting', () => {
  assert.equal(computeGGCMetrics({ ...input, arrivalRatePerMinute: 0 }).averageWaitQueueMinutes, 0)
  assert.equal(computeGGCMetrics({ ...input, arrivalScv: 0, serviceScv: 0 }).averageWaitQueueMinutes, 0)
})
test('invalid inputs fail instead of leaking NaN', () => {
  for (const changes of [{ arrivalRatePerMinute: NaN }, { serviceScv: Infinity }, { serverCount: 1.5 }, { averageServiceMinutes: 0 }, { arrivalScv: -1 }]) assert.throws(() => computeGGCMetrics({ ...input, ...changes }))
})
test('sample variance uses n minus one; invalid samples excluded', () => {
  const result = sampleMoments([2, 4, 6, NaN, -1]); assert.equal(result.count, 3); close(result.mean, 4); close(result.variance, 4); close(result.scv, .25)
})
test('simultaneous arrivals are retained; overnight gaps excluded', () => {
  const intervals = interArrivalMinutes(['2026-09-28T01:00:00Z', '2026-09-29T01:00:00Z', '2026-09-29T01:00:00Z', '2026-09-29T01:05:00Z'])
  assert.deepEqual(intervals, [0, 5])
})
test('pickup parsing uses Manila offset and accepts stored UTC', () => {
  assert.equal(pickupDeadline({ 'Transaction Type': 'schedule', 'Pickup Date': '2026-09-29', 'Pickup Time': '10:00' }), '2026-09-29T02:00:00.000Z')
  assert.equal(pickupDeadline({ 'Transaction Type': 'walk-in' }), null)
  assert.equal(pickupDeadline({ 'Transaction Type': 'schedule', 'Pickup Date': 'bad', 'Pickup Time': '10:00' }), null)
})
test('walk-ins preserve FCFS even when a newer job is shorter', () => {
  const ranked = rankWaitingJobs([job('new', 1, { serviceMinutes: 1 }), job('old', 0, { serviceMinutes: 30 })], settings, now)
  assert.deepEqual(ranked.map(row => row.job.id), ['old', 'new'])
})
test('walk-ins keep FIFO precedence even when a scheduled pickup is urgent', () => {
  const jobs = [job('walk'), job('urgent', 1, { dueAt: new Date(now + 3 * 60_000).toISOString() }), job('future', 2, { dueAt: new Date(now + 60 * 60_000).toISOString() })]
  assert.deepEqual(rankWaitingJobs(jobs, settings, now).map(row => row.job.id), ['walk', 'urgent', 'future'])
})
test('walk-in FIFO uses submission time even after out-of-order approvals', () => {
  const older = job('older', 9, { submittedAt: new Date(now - 30 * 60_000).toISOString(), serviceMinutes: 30 })
  const newer = job('newer', 1, { submittedAt: new Date(now - 20 * 60_000).toISOString() })
  assert.deepEqual(rankWaitingJobs([newer, older], { ...settings, laneAlgorithms: { 'walk-in': 'spt', schedule: 'dispatch' } }, now).map(row=>row.job.id), ['older','newer'])
})
test('ATC uses separate setup and print duration with a normalized duration penalty', () => {
  const due = job('scheduled', 0, { dueAt: new Date(now + 15 * 60_000).toISOString(), setupMinutes: 2, weight: 2 })
  close(atcPriority(due, now, 3, settings), 2 / 5 * Math.exp(-10 / 6))
  close(atcPriority(due, now, 3, { ...settings, pagePenalty: 2 }), 2 / 5 * Math.exp(-10 / 6) / 4)
})
test('CPM gives preference to the least deadline slack without requiring workflow tasks', () => {
  const rows = [{id:'short', duration:2, due:10}, {id:'long', duration:10, due:15}].map(({id,duration,due})=>({
    id, order_number:id, created_at:new Date(now).toISOString(), estimated_duration_minutes:duration, pickupAt:new Date(now+due*60000).toISOString(), service_options:{},
  }))
  assert.deepEqual(sortOrders(rows,'cpm',now).map(row=>row.id),['long','short'])
})
test('tandem phases feed departure SCV into the printer and sum waiting, Little’s Law and turnaround', () => {
  const fixture = {arrivalIntervals:[5,15], timings:[{totalMinutes:5,printedPages:20},{totalMinutes:9,printedPages:40}], activeAdmins:1, activePrinters:1, pagesPerMinute:10}
  const metrics = computeTandemMetrics(fixture)
  const departure = (1 - .4 ** 2) * .5 + .4 ** 2 * .125
  const w1 = (.5 + .125) / 2 * .4 / (.25 * .6)
  const w2 = (departure + 2 / 9) / 2 * .3 / (1 / 3 * .7)
  close(metrics.arrivalRatePerMinute,.1)
  close(metrics.adminRate,.25); close(metrics.printerRate,1/3)
  close(metrics.departureScv,departure)
  close(metrics.adminWaitMinutes,w1); close(metrics.printWaitMinutes,w2)
  close(metrics.averageQueueLength,.1*(w1+w2)); close(metrics.averageSystemLength,.1*(w1+w2+7))
  close(metrics.waitingBurdenRatio,(w1+w2)/(w1+w2+7)); close(metrics.serviceTimeProportion,1-metrics.waitingBurdenRatio)
  assert.equal(walkInPickupEstimate(0,metrics),new Date((w1+w2+7+2)*60000).toISOString())
  for (const change of [{activeAdmins:0},{activePrinters:0},{pagesPerMinute:null},{arrivalIntervals:[1,1]},{arrivalIntervals:[]}]) {
    assert.equal(computeTandemMetrics({...fixture,...change}).averageWaitQueueMinutes,null)
  }
})
test('hourly traffic uses within-hour gaps and classifies against historical mean plus deviation',()=>{
  const dates = ['2026-11-28T01:00Z','2026-11-28T01:10Z','2026-11-28T02:00Z','2026-11-28T02:05Z','2026-11-29T01:00Z','2026-11-29T01:02Z']
  const traffic = hourlyTraffic(dates, Date.parse('2026-11-29T01:05Z'))
  close(traffic.value,1); close(traffic.threshold,.4); assert.equal(traffic.classification,'peak')
  assert.equal(hourlyTraffic(dates,Date.parse('2026-11-29T01:01Z')).classification,'unknown')
  assert.equal(hourlyTraffic(dates,Date.parse('2026-11-29T00:59Z')).classification,'non-peak')
})
test('parallel backlog projections exclude target service from its wait', () => {
  const jobs = [job('a'), job('b', 1), job('c', 2)]
  assert.deepEqual(planQueue(jobs, settings, now).map(row => row.estimatedWaitMinutes), [0, 5, 10])
  assert.deepEqual(planQueue(jobs, { ...settings, activeServers: 2 }, now).map(row => row.estimatedWaitMinutes), [0, 0, 5])
})
test('processing residuals occupy slots; closed orders excluded', () => {
  const jobs = [job('active', 0, { status: 'processing', serviceMinutes: 10, startedAt: new Date(now - 4 * 60_000).toISOString() }), job('waiting'), job('done', 0, { status: 'completed' })]
  const plan = planQueue(jobs, settings, now); assert.equal(plan.length, 2); assert.equal(plan.find(row => row.id === 'waiting').estimatedWaitMinutes, 6)
})
test('overdue or untimed active work has unknown remaining time', () => {
  const active = job('active', 0, { status: 'processing', startedAt: new Date(now - 20 * 60_000).toISOString() })
  const plan = planQueue([active, job('waiting')], settings, now)
  assert.equal(plan[0].estimatedCompletionMinutes, null); assert.equal(plan[1].estimatedWaitMinutes, null)
  const parallel = planQueue([active, job('waiting')], { ...settings, activeServers: 2 }, now)
  assert.equal(parallel[1].estimatedWaitMinutes, 0)
})
test('paused queue returns unavailable estimates; IDs and ticket order stable', () => {
  const plan = planQueue([job('a'), job('b', 1)], { ...settings, activeServers: 0 }, now)
  assert.deepEqual(plan.map(row => row.id), ['a', 'b']); assert.ok(plan.every(row => row.estimatedWaitMinutes === null))
})
test('server metadata does not invalidate dispatch settings', () => {
  assert.equal(planQueue([job('a')], { ...settings, isConfigured: false }, now)[0].estimatedWaitMinutes, 0)
  assert.throws(() => planQueue([job('a')], { ...settings, atcLookahead: NaN }, now))
})
test('refresh cadence follows load within the supported 15-30 second band', () => {
  assert.equal(queueRefreshMilliseconds('normal'), 30000); assert.equal(queueRefreshMilliseconds('overloaded'), 15000)
})
