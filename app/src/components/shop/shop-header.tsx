import Link from 'next/link'
import { SystemLogo } from '@/components/system-logo'

export function ShopHeader() {
  return <header className="shop-header">
    <div className="shop-header-inner">
      <Link href="/order" className="shop-brand" aria-label="JandC Internet Cafe and Services home">
        <SystemLogo className="customer-logo" sizes="(max-width: 480px) 90px, (max-width: 760px) 115px, 220px" preload />
        <span className="customer-brand-title">JandC Internet Cafe and Services</span>
      </Link>
    </div>
  </header>
}
