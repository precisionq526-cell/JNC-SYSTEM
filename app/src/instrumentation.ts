export async function register() {
  if (process.env.VERCEL === '1' || process.env.KIOSK_DEPLOYMENT === 'cloud') return
  if (process.env.KIOSK_DISABLE_BACKGROUND_WORKERS === '1') return
  if (process.env.NEXT_PHASE === 'phase-production-build') return
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startAutomaticKioskSync } = await import('@/lib/sync/automatic-sync')
    startAutomaticKioskSync()
    const {startSopMaintenance}=await import('@/lib/sop/maintenance')
    startSopMaintenance()
    const { startTicketEmailWorker } = await import('@/lib/server/ticket-email')
    startTicketEmailWorker()
    const { startPrintMonitor } = await import('@/lib/printing/windows-job-monitor')
    startPrintMonitor()
    const { startAutomaticPrintWorker } = await import('@/lib/printing/automatic-print')
    startAutomaticPrintWorker()
    if (process.platform === 'win32') {
      const { scanWindowsPrinters } = await import('@/lib/hardware/windows-printers')
      void scanWindowsPrinters().catch(() => {})
    }
  }
}
