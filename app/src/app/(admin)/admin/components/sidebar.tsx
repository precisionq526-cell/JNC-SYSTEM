'use client'

import Link from 'next/link'
import { SystemLogo } from '@/components/system-logo'
import { usePathname, useRouter } from 'next/navigation'
import { useState } from 'react'
import { Home, Zap, CalendarDays, Clock, BarChart3, Settings, ReceiptText, ListOrdered, ArrowUpRight, LogOut, ChevronDown } from 'lucide-react'
import { useAuth } from '@/lib/hooks/use-auth'
import { useAdminAppearance } from '@/components/admin/appearance'

const links = [
  { name: 'Home', icon: Home, path: '/admin' },
  { name: 'Orders', icon: ReceiptText, path: '/admin/orders' },
  { name: 'Queue', icon: ListOrdered, path: '/admin/queue' },
  { name: 'History', icon: Clock, path: '/admin/history' },
  { name: 'Analytics', icon: BarChart3, path: '/admin/analytics' },
  { name: 'Settings', icon: Settings, path: '/admin/settings' },
]

export default function AdminSidebar() {
  const pathname = usePathname()
  const router = useRouter()
  const { signOut } = useAuth()
  const { appearance } = useAdminAppearance()
  const [leaving, setLeaving] = useState(false)
  const queueActive = ['/admin/queue','/admin/walk-ins','/admin/scheduled'].some(path=>pathname===path||pathname.startsWith(path+'/'))
  const [queueOpen,setQueueOpen] = useState(queueActive)
  const handleSignOut = async () => {
    setLeaving(true)
    try { await signOut(); router.replace('/login?redirect=/admin'); router.refresh() }
    finally { setLeaving(false) }
  }
  return (
    <aside className="admin-sidebar">
      <Link href="/admin" className="admin-logo-slot" aria-label="JandC admin home"><SystemLogo className="admin-system-logo" customSrc={appearance.logo} sizes="(max-width: 900px) 60px, 240px" preload /></Link>
      <nav className="admin-nav" aria-label="Administration">
        {links.map(link => {
          const Icon = link.icon
          const active = pathname === link.path || (link.path !== '/admin' && pathname.startsWith(link.path))
          if(link.name==='Queue') return <div className="ref-queue-navigation" key="queue">
            <button type="button" className="ref-queue-toggle" aria-expanded={queueOpen} aria-controls="admin-queue-choices" data-active={queueActive} onClick={()=>setQueueOpen(value=>!value)} title="Queue"><ListOrdered size={19}/><span>Queue</span><ChevronDown className="ref-queue-chevron" size={18}/></button>
            {queueOpen&&<div id="admin-queue-choices" className="ref-queue-choices">
              <Link href="/admin/walk-ins" title="Walk-in queue" aria-current={pathname==='/admin/walk-ins'?'page':undefined}><Zap size={18}/><span>Walk-ins</span></Link>
              <Link href="/admin/scheduled" title="Scheduled queue" aria-current={pathname==='/admin/scheduled'?'page':undefined}><CalendarDays size={18}/><span>Scheduled</span></Link>
            </div>}
          </div>
          return <Link key={link.path} href={link.path} title={link.name} aria-label={link.name} aria-current={active ? 'page' : undefined}><Icon size={19} /><span>{link.name}</span></Link>
        })}
      </nav>
      <div className="admin-sidebar-footer"><Link href="/order" title="View print shop"><ArrowUpRight size={17} /><span>View print shop</span></Link><button type="button" title="Sign out" onClick={() => void handleSignOut()} disabled={leaving}><LogOut size={17} /><span>{leaving ? 'Signing out…' : 'Sign out'}</span></button><p>JandC · Shop administration</p></div>
    </aside>
  )
}
