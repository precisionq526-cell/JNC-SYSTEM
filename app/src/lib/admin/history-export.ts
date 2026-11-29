import { pickupDeadline } from '@/lib/queue/scheduling'
import type { HistoryRecord } from './history-record'

export type ExportHistoryRecord = {
  order_id:string; category:'Scheduled'|'Walk-in'; source:'online'|'kiosk'; status:string
  submitted:string|null; scheduled_pickup:string|null; confirmed:string|null; printing_started:string|null
  finishing_started:string|null; ready_for_pickup:string|null; collected:string|null
  pages:number|null; paper:string|null; color:string|null; copies:number|null; double_sided:boolean
  total:number|null; paid:boolean|null; payment_method:string|null
}
const count = (value:unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000000 ? value : null
const date = (value:unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const choice = (value:unknown, allowed:string[]) => typeof value === 'string' && allowed.includes(value) ? value : null

export function closedHistoryRecord(row:{status:string;history_origin?:string;disposal_recorded_at?:unknown}) {
  return ['collected','cancelled','failed'].includes(row.status)
    || row.status === 'completed' && (row.history_origin === 'imported' || !!row.disposal_recorded_at)
}

// Only explicitly approved transaction fields cross the export boundary. Never
// copy free-text notes, filenames, customer details, arbitrary options or UUIDs.
export function exportHistoryRecord(row:Pick<HistoryRecord,'order_number'|'source'|'status'|'created_at'|'confirmed_at'|'started_at'|'finishing_at'|'completed_at'|'collected_at'|'service_options'|'total_price'|'is_paid'|'payment_method'> & {worksheet?:boolean;pricing_quote?:{pages?:unknown[]}|null}):ExportHistoryRecord {
  const options=row.service_options ?? {}, pickup=pickupDeadline(options)
  const copyValue=typeof options.Copies === 'number' ? options.Copies : typeof options.Copies === 'string' && /^\d{1,6}$/.test(options.Copies) ? Number(options.Copies) : null
  return {
    order_id:typeof row.order_number === 'string' ? row.order_number.slice(0,100) : '', category:pickup ? 'Scheduled' : 'Walk-in', source:row.source === 'online' ? 'online' : 'kiosk',
    status:choice(row.status,['completed','collected','cancelled','failed']) ?? 'closed', submitted:date(row.created_at),scheduled_pickup:date(pickup),
    confirmed:date(row.confirmed_at),printing_started:date(row.started_at),finishing_started:date(row.finishing_at),ready_for_pickup:date(row.completed_at),collected:date(row.collected_at),
    pages:count(options['Total pages']) ?? (Array.isArray(row.pricing_quote?.pages) ? count(row.pricing_quote.pages.length) : null),
    paper:choice(options['Paper Size'],['A4','Short','Long','Legal','Letter']),
    color:choice(options['Print Color'] ?? options['Color Mode'],['B&W','Black & white','Black and White','Colored','Color']),
    copies:count(copyValue),double_sided:options['Back to back'] === true || typeof options['Back to back'] === 'string' && ['yes','true'].includes(options['Back to back'].toLowerCase()),
    total:typeof row.total_price === 'number' && Number.isFinite(row.total_price) ? row.total_price : null,
    paid:row.worksheet ? null : row.is_paid === true,payment_method:choice(row.payment_method,['cash','gcash','maya']),
  }
}
export function historyCsvRows(records:ExportHistoryRecord[]):unknown[][] {
  return [
    ['Order ID','Category','Source','Status','Submitted','Scheduled pickup','Confirmed','Printing started','Finishing started','Ready for pickup','Collected','Pages','Paper size','Print color','Copies','Double sided','Total','Paid','Payment method'],
    ...records.map(row=>[row.order_id,row.category,row.source,row.status,row.submitted,row.scheduled_pickup,row.confirmed,row.printing_started,row.finishing_started,row.ready_for_pickup,row.collected,row.pages,row.paper,row.color,row.copies,row.double_sided,row.total,row.paid,row.payment_method]),
  ]
}
