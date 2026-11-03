import type { PrinterScanSnapshot } from '../hardware/windows-printers'

type Result = { ok: true; data: PrinterScanSnapshot } | { ok: false; error: string }
type State = { data: PrinterScanSnapshot | null; error: string | null; loading: boolean; refreshing: boolean; updatedAt: string | null }
export const EMPTY_PRINTER_STATE: State = { data: null, error: null, loading: true, refreshing: false, updatedAt: null }

// This cache lives only in the current browser tab. No printer data or admin
// credentials are persisted to browser storage.
export function createPrinterStore(load: (force: boolean) => Promise<Result>, now = Date.now) {
  let state = EMPTY_PRINTER_STATE, lastRequest = -Infinity, pending: Promise<void> | null = null, forced = false
  const listeners = new Set<() => void>()
  const publish = (patch: Partial<State>) => { state = { ...state, ...patch }; for (const listener of listeners) listener() }
  const refresh = (force = false): Promise<void> => {
    if (pending) {
      if (force && !forced) return pending.then(() => refresh(true))
      return pending
    }
    const interval = state.data?.refreshing ? 5_000 : 30_000
    if (!force && now() - lastRequest < interval) return Promise.resolve()
    lastRequest = now(); forced = force
    publish({ refreshing: true })
    pending = (async () => {
      try {
        const result = await load(force)
        if (result.ok) publish({ data: result.data, error: result.data.refreshError ?? null, updatedAt: result.data.scannedAt })
        else publish({ error: result.error, ...(result.error === 'Unauthorized' ? { data: null, updatedAt: null } : {}) })
      } catch { publish({ error: 'Printer status could not be refreshed. Check the shop server connection, then try again.' }) }
      finally { publish({ loading: false, refreshing: false }); pending = null }
    })()
    return pending
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    refresh,
  }
}
