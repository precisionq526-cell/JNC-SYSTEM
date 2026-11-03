import { z } from 'zod'
const nullableDate = z.iso.datetime({ offset: true }).nullable().default(null)
export const historyRecordSchema = z.object({
  id: z.uuid(), order_number: z.string().trim().min(1).max(100), source: z.enum(['online', 'kiosk']),
  status: z.enum(['completed', 'collected', 'cancelled', 'failed']), created_at: z.iso.datetime({ offset: true }),
  confirmed_at: nullableDate, started_at: nullableDate, finishing_at: nullableDate, completed_at: nullableDate, collected_at: nullableDate,
  customer_name: z.string().max(120).nullable().default(null), customer_email: z.email().max(254).nullable().default(null),
  customer_phone: z.string().max(30).nullable().default(null), admin_notes: z.string().max(2000).nullable().default(null),
  service_options: z.record(z.string(), z.unknown()).refine(value => JSON.stringify(value).length <= 15000, 'Printing configuration is too large.'),
  estimated_duration_minutes: z.number().positive().nullable().default(null), total_price: z.number().finite().min(0).max(999999),
  is_paid: z.boolean(), payment_method: z.string().max(40).nullable().default(null), history_origin: z.enum(['order', 'imported']).optional(),
}).superRefine((record, ctx) => {
  if (['completed', 'collected'].includes(record.status) && !record.completed_at) ctx.addIssue({ code: 'custom', message: 'Completed orders require a completion timestamp.' })
  const times = [record.created_at, record.confirmed_at, record.started_at, record.finishing_at, record.completed_at, record.collected_at].filter((time): time is string => !!time).map(Date.parse)
  if (times.some((time, index) => index > 0 && time < times[index - 1])) ctx.addIssue({ code: 'custom', message: 'Historical timestamps must follow the order workflow.' })
})
export type HistoryRecord = z.infer<typeof historyRecordSchema>
export const historyEditSchema = z.object({
  customer_name: z.string().trim().max(120).nullable(), customer_email: z.union([z.email().max(254), z.literal('')]).nullable(),
  customer_phone: z.string().trim().max(30).nullable(), admin_notes: z.string().trim().max(2000).nullable(),
}).strict()
export function parseHistoryImport(text: string): HistoryRecord[] {
  if (text.length > 5 * 1024 * 1024) throw new Error('Import a JSON file up to 5 MB.')
  const value = JSON.parse(text)
  const records = z.array(historyRecordSchema).min(1).max(500).parse(Array.isArray(value) ? value : value.records)
  if (new Set(records.map(row => row.id)).size !== records.length || new Set(records.map(row => row.order_number.toLowerCase())).size !== records.length) throw new Error('The import contains duplicate Order IDs or numbers.')
  return records
}
