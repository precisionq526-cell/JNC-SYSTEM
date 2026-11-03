// Shared by the browser and server; no Windows APIs or credentials here.
export function canAttemptPrint(printer: { status: string; issues?: string[] }): boolean {
  if (['idle','printing','warming_up','unknown'].includes(printer.status)) return true
  return printer.status === 'attention' && !!printer.issues?.length
    && printer.issues.every(issue => ['Low paper','Low toner'].includes(issue))
}
