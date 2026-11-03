import Image from 'next/image'

export const SYSTEM_LOGO_SRC = '/branding/system-logo-20261027.png'

/** Display the supplied artwork without its empty canvas; the original PNG stays intact. */
export function SystemLogo({ className = '', sizes = '220px', preload = false, customSrc }: {
  className?: string
  sizes?: string
  preload?: boolean
  customSrc?: string | null
}) {
  const custom = !!customSrc
  return <span className={`system-logo ${className}`} style={{ height: 'auto' }}>
    <Image src={customSrc || SYSTEM_LOGO_SRC} alt="JNConnect" width={custom ? 438 : 4400} height={custom ? 129 : 2600}
      sizes={sizes} preload={preload} unoptimized={custom}
      style={{ position: 'absolute', left: 0, top: custom ? 0 : `${-769 / 1276 * 100}%`,
        width: '100%', height: custom ? '100%' : 'auto', maxWidth: 'none', maxHeight: 'none', objectFit: custom ? 'contain' : undefined }} />
  </span>
}
