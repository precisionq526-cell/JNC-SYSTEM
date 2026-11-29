'use client'

import { useEffect, useState } from 'react'

export function PickupCountdown({ pickupAt }: { pickupAt: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const remaining = Math.max(0, Math.ceil((Date.parse(pickupAt) - now) / 1000))
  if (!Number.isFinite(remaining)) return null
  const label = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0')
  return <p className="ticket-note">Estimated pickup {new Date(pickupAt).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' })} · <time aria-live="off">{label} remaining</time></p>
}
