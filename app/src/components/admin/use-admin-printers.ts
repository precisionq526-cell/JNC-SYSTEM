'use client'
import { useEffect, useSyncExternalStore } from 'react'
import { scanAdminPrintersAction } from '@/lib/admin/read-client'
import { createPrinterStore, EMPTY_PRINTER_STATE } from '@/lib/admin/printer-store'

const store = createPrinterStore(scanAdminPrintersAction)
let subscribers = 0, stop: (() => void) | undefined
const manualRefresh = () => store.refresh(true)

export function useAdminPrinters(enabled = true) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_PRINTER_STATE)
  useEffect(() => {
    if (!enabled) return
    if (++subscribers === 1) {
      const wake = () => { if (document.visibilityState !== 'hidden') void store.refresh() }
      const timer = setInterval(wake, 5_000)
      window.addEventListener('online', wake); window.addEventListener('focus', wake)
      document.addEventListener('visibilitychange', wake)
      wake()
      stop = () => {
        clearInterval(timer)
        window.removeEventListener('online', wake); window.removeEventListener('focus', wake)
        document.removeEventListener('visibilitychange', wake)
      }
    }
    return () => { if (--subscribers === 0) { stop?.(); stop = undefined } }
  }, [enabled])
  return { ...state, refresh: manualRefresh, refreshIntervalSeconds: 30, loadingLabel: 'Checking installed printers…' }
}
