import type { PrintSide } from './print-plan'

type Attempt = { file_id: string; printer_name: string; side: string; manual_copy: number }
type History = { metadata: Record<string, unknown> }

export function otherPrintQueue(input: {
  fileId?: string; printerName: string; side: PrintSide; manualCopy: number; reprintOf?: string
  runs: Attempt[]; history: History[]
}): string | undefined {
  if (!input.fileId || !input.printerName || input.reprintOf) return undefined
  const run = [...input.runs].reverse().find(row => row.file_id === input.fileId && row.side === input.side
    && (input.side === 'all' || row.manual_copy === input.manualCopy))
  const history = input.history.find(row => row.metadata.fileId === input.fileId && (row.metadata.side ?? 'all') === input.side
    && (input.side === 'all' || row.metadata.manualCopy === input.manualCopy))
  const printer = run?.printer_name ?? history?.metadata.printerName
  return typeof printer === 'string' && printer !== input.printerName ? printer : undefined
}
