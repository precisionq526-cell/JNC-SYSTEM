import type { ScannedPrinter } from '../hardware/windows-printers'
import { printerPaperKind } from './print-plan'

export function isAutomaticPrinterReady(printer: Pick<ScannedPrinter, 'status'> & { isVirtual?: boolean }) {
  return !printer.isVirtual && (printer.status === 'idle' || printer.status === 'warming_up')
}
export function chooseAutomaticPrinter(printers: ScannedPrinter[], options: Record<string, unknown>) {
  const color = String(options['Print Color'] ?? options['Color Mode'] ?? 'B&W').toLowerCase()
  const needsColor = !/b&w|black|monochrome/.test(color)
  const duplex = ['yes', 'true'].includes(String(options['Back to back'] ?? 'No').toLowerCase())
  return printers.filter(printer => !printer.isVirtual && isAutomaticPrinterReady(printer)
    && (!needsColor || printer.supportsColor === true) && (!duplex || printer.supportsDuplex === true))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
    .find(printer => { try { printerPaperKind(String(options['Paper Size'] ?? 'A4'), printer.paperSizes ?? []); return true } catch { return false } })
}
