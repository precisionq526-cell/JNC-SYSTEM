export const ORDER_SORTS = [
  ['dispatch', 'ATC-P · print-shop priority'], ['id', 'Order ID'], ['fifo', 'FIFO · oldest submission'], ['lifo', 'LIFO · newest submission'],
  ['edd', 'Earliest due date'], ['ldd', 'Latest due date'], ['spt', 'Shortest processing time'], ['lpt', 'Longest processing time'], ['cpm', 'Critical Path Method'],
] as const
export type OrderSort = typeof ORDER_SORTS[number][0]
export interface WorkflowTask { id: string; minutes: number; dependsOn: string[] }
/** Longest dependency path within one job. Independent orders never acquire invented edges. */
export function criticalPathMinutes(tasks: WorkflowTask[]): number {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 100) throw new Error('CPM requires saved workflow tasks and dependencies.')
  const byId = new Map(tasks.map(task => [task.id, task])), done = new Map<string, number>(), visiting = new Set<string>()
  if (byId.size !== tasks.length) throw new Error('CPM task IDs must be unique.')
  const visit = (id: string): number => {
    if (done.has(id)) return done.get(id)!
    const task = byId.get(id)
    if (!task || !Number.isFinite(task.minutes) || task.minutes <= 0 || !Array.isArray(task.dependsOn)) throw new Error('CPM task duration or dependency is missing.')
    if (visiting.has(id)) throw new Error('CPM dependencies contain a cycle.')
    visiting.add(id)
    const duration = task.minutes + Math.max(0, ...task.dependsOn.map(visit))
    visiting.delete(id); done.set(id, duration); return duration
  }
  return Math.max(...tasks.map(task => visit(task.id)))
}
interface SortableOrder { id: string; order_number: string; created_at: string; estimated_duration_minutes: number | null; pickupAt?: string | null; service_options: Record<string, unknown>; dispatch?: { position: number | null } }
export function workflowDuration(order: SortableOrder) {
  const raw = order.service_options['Workflow tasks']
  return criticalPathMinutes(typeof raw === 'string' ? JSON.parse(raw) : raw as WorkflowTask[])
}
export function sortOrders<T extends SortableOrder>(orders: T[], method: OrderSort, now = Date.now()): T[] {
  const chronological = (a: T, b: T) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id)
  const due = (o: T) => o.pickupAt ? Date.parse(o.pickupAt) : null
  const duration = (o: T) => o.estimated_duration_minutes ?? 0
  const slack = (o: T) => due(o) === null ? Infinity : (due(o)! - now) / 60_000 - duration(o)
  return orders.slice().sort((a, b) => {
    let result = 0
    if (method === 'id') result = a.order_number.localeCompare(b.order_number, undefined, { numeric: true })
    else if (method === 'lifo') result = Date.parse(b.created_at) - Date.parse(a.created_at)
    else if (method === 'edd' || method === 'ldd') { const x = due(a), y = due(b); result = x === null ? y === null ? 0 : 1 : y === null ? -1 : method === 'edd' ? x - y : y - x }
    else if (method === 'spt' || method === 'lpt') result = (duration(a) - duration(b)) * (method === 'spt' ? 1 : -1)
    else if (method === 'cpm') result = slack(a) - slack(b)
    else if (method === 'dispatch') result = (a.dispatch?.position ?? 0) - (b.dispatch?.position ?? 0)
    return result || chronological(a, b)
  })
}
