// Shared by the browser and server; no Windows APIs or credentials here.
export function canAttemptPrint(printer: { status: string; issues?: string[]; isVirtual?: boolean }): boolean {
  if (printer.isVirtual) return false
  if (['idle','printing','warming_up','unknown'].includes(printer.status)) return true
  return printer.status === 'attention' && !!printer.issues?.length
    && printer.issues.every(issue => ['Low paper','Low toner'].includes(issue))
}
