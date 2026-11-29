import 'server-only'
import { intakeAvailability, manilaClock } from '@/lib/sop/policy'
import { loadSopSettings } from '@/lib/sop/settings-server'
import { loadHourlyTraffic } from './walk-in-arrivals'

export async function scheduledProductionGate(now = new Date()) {
  const { policy, configured } = await loadSopSettings()
  if (!configured || !intakeAvailability(policy, now).accepting) return 'Scheduled production is outside the shop’s working hours.'
  // Use the saved closing time. The default final hour is 6:00–7:00 PM.
  const minute = manilaClock(now).minute
  if (minute >= policy.closingMinute - 60 && minute < policy.closingMinute) return null
  const traffic = await loadHourlyTraffic(now.getTime()).catch(() => null)
  if (traffic?.classification === 'non-peak') return null
  return traffic?.classification === 'peak'
    ? 'Scheduled production waits for non-peak traffic or the final hour before closing.'
    : 'Scheduled production waits for enough traffic data or the final hour before closing.'
}

export async function walkInProductionReservedHour(now = new Date()) {
  const { policy } = await loadSopSettings()
  const minute = manilaClock(now).minute
  return minute >= policy.closingMinute - 60 && minute < policy.closingMinute
    && intakeAvailability(policy, now).accepting
}
