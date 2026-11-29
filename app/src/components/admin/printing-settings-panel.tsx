'use client'

import { useState } from 'react'
import { Printer } from 'lucide-react'
import toast from 'react-hot-toast'
import type { automaticPrintingState } from '@/lib/printing/automatic-print'
import { announceOrdersChanged } from '@/lib/admin/order-events'
import { useAdminData } from './use-admin-data'
import DataStatus from './data-status'

type PrintingState = ReturnType<typeof automaticPrintingState>
async function loadPrintingSettings(): Promise<{ok:true;data:PrintingState} | {ok:false;error:string}> {
  const response = await fetch('/api/admin/print/automatic', { cache:'no-store', credentials:'same-origin' })
  return response.json()
}

export function PrintingSettingsPanel() {
  const state = useAdminData(loadPrintingSettings,5000)
  const [busy,setBusy] = useState(false)
  const changeMode = async (mode: PrintingState['mode']) => {
    setBusy(true)
    try {
      const response = await fetch('/api/admin/print/automatic', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({mode}) })
      const result = await response.json()
      if (!response.ok || !result.ok) throw new Error(result.error ?? 'Printing mode could not be saved.')
      announceOrdersChanged()
      await state.refresh()
      toast.success(mode === 'manual' ? 'Manual printing enabled. New jobs wait for staff.' : 'Automatic printing enabled.')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Printing mode could not be saved.') }
    finally { setBusy(false) }
  }
  return <section className="ref-settings-card">
    <div className="ref-section-heading"><h2><Printer size={21}/>Printing controls</h2><DataStatus {...state}/></div>
    <label className="ref-setting-line"><span>Printing mode</span><select aria-label="Printing mode" value={state.data?.mode ?? ''} disabled={busy || !state.data || !!state.error} onChange={event => void changeMode(event.target.value as PrintingState['mode'])}>
      {!state.data && <option value="">Loading…</option>}<option value="automatic">Automatic</option><option value="manual">Manual</option>
    </select></label>
    <p className="ref-setting-help">{state.data?.mode === 'manual'
      ? 'Orders wait for staff. Open an order, choose a printer, review its files and click Confirm Print.'
      : 'The system assigns released files to available compatible printers and starts printing automatically.'}</p>
    <p className="ref-setting-help">The mode is saved on the shop server. Jobs already being submitted or printed continue when the mode changes. Staff check the finished output in both modes.</p>
  </section>
}
