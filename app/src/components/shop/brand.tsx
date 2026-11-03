import { SystemLogo } from '@/components/system-logo'

export function Brand({ compact = false }: { compact?: boolean }) {
  return <span className={`brand-lockup ${compact ? 'brand-compact' : ''}`}>
    <SystemLogo className="brand-logo" sizes="140px" preload />
    <span className="brand-name">JandC<span>Internet Cafe & Services</span></span>
  </span>
}
