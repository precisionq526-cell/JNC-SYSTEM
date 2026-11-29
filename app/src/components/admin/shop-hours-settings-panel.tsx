'use client'

import { useState, type FormEvent } from 'react'
import { CalendarDays, Save } from 'lucide-react'
import toast from 'react-hot-toast'
import { getSopSettingsAction } from '@/lib/admin/read-client'
import { saveSopSettingsAction } from '@/lib/actions/sop-operations'
import { policyClock, shopHoursLabel } from '@/lib/sop/policy'
import { announceOrdersChanged } from '@/lib/admin/order-events'
import { useAdminData } from './use-admin-data'
import DataStatus from './data-status'

const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
type HoursDraft = { opening: string; closing: string; workingDays: number[] }
const minutes = (value: string) => /^\d{2}:\d{2}$/.test(value) ? Number(value.slice(0,2))*60 + Number(value.slice(3)) : NaN

export function ShopHoursSettingsPanel() {
  const state = useAdminData(getSopSettingsAction,30000)
  const [draft,setDraft] = useState<HoursDraft | null>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState<string | null>(null)
  const policy = state.data?.policy
  const hours = draft ?? { opening:policy ? policyClock(policy.openingMinute) : '', closing:policy ? policyClock(policy.closingMinute) : '', workingDays:policy?.workingDays ?? [] }
  const change = (patch: Partial<HoursDraft>) => { setDraft({...hours,...patch}); setError(null) }
  const invalid = !hours.workingDays.length || !Number.isFinite(minutes(hours.opening)) || !Number.isFinite(minutes(hours.closing)) || minutes(hours.opening) >= minutes(hours.closing)
  const unavailable = !state.data?.configured || state.data.offline || !!state.error
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (invalid || unavailable || busy) return
    setBusy(true); setError(null)
    try {
      const result = await saveSopSettingsAction({openingMinute:minutes(hours.opening),closingMinute:minutes(hours.closing),workingDays:hours.workingDays})
      if (!result.ok) { setError(result.error); return }
      setDraft(null); announceOrdersChanged(); await state.refresh()
      toast.success('Shop hours and working days saved.')
    } catch { setError('Shop hours could not be saved. Your edits are kept; reconnect and retry.') }
    finally { setBusy(false) }
  }
  return <section className="ref-settings-card">
    <div className="ref-section-heading"><h2><CalendarDays size={21}/>Shop hours & working days</h2><DataStatus {...state}/></div>
    <p className="ref-setting-help">Set the hours and days available for order intake and pickup. The final hour before closing is for scheduled orders. All times use Asia/Manila.</p>
    {policy && <p className="ref-setting-help">Current schedule: {shopHoursLabel(policy)}</p>}
    <form onSubmit={save}>
      <fieldset className="ref-shop-hours-fields" disabled={busy || unavailable}>
        <div className="ref-shop-hours-times">
          <label className="field">Opening time<input aria-label="Opening time" type="time" step="60" required value={hours.opening} onChange={event => change({opening:event.target.value})}/></label>
          <label className="field">Closing time<input aria-label="Closing time" type="time" step="60" required value={hours.closing} onChange={event => change({closing:event.target.value})}/></label>
        </div>
        <fieldset className="ref-shop-working-days"><legend>Working days</legend>{days.map((day,index) => <label key={day}><input type="checkbox" checked={hours.workingDays.includes(index)} onChange={event => change({workingDays:event.target.checked ? [...hours.workingDays,index] : hours.workingDays.filter(value => value !== index)})}/>{day}</label>)}</fieldset>
        {draft && invalid && <p className="ref-error" role="alert">Select at least one working day. Closing time must be after opening time.</p>}
        <button className="button button-primary" disabled={!draft || invalid}><Save size={17}/>{busy ? 'Saving…' : 'Save shop schedule'}</button>
      </fieldset>
      {error && <p className="ref-error" role="alert">{error}</p>}
      {state.data && unavailable && <p className="ref-setting-help">Connect to the configured shop database to edit this schedule.</p>}
    </form>
  </section>
}
