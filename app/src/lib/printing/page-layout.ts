/** Saved in service_options as JSON so every preview and the spooler share millimetres. */
export interface PageLayout {
  border?: { enabled: boolean; style: 'solid' | 'dashed' | 'dotted'; width: number; color: string; inset: number }
  images?: Record<string, { x: number; y: number }>
  orientation?: 'auto' | 'portrait' | 'landscape'
}
export const MM = 72 / 25.4
export const imageLayoutKey = (name: string, size: number) => `${name}:${size}`
export function transferImagePosition(layout: PageLayout, from: { name: string; size: number }, to: { name: string; size: number }): PageLayout {
  const previousKey = imageLayoutKey(from.name, from.size)
  const nextKey = imageLayoutKey(to.name, to.size)
  const position = layout.images?.[previousKey]
  if (!position || previousKey === nextKey) return layout
  const images = { ...layout.images, [nextKey]: position }
  delete images[previousKey]
  return { ...layout, images }
}
export function readPageLayout(raw: unknown): PageLayout {
  if (raw === undefined || raw === '') return {}
  if (typeof raw !== 'string' || raw.length > 12000) throw new Error('Invalid saved page layout.')
  const value = JSON.parse(raw) as PageLayout
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid saved page layout.')
  if (Object.keys(value).some(key => !['border', 'images', 'orientation'].includes(key))) throw new Error('Unknown page layout setting.')
  if (value.orientation && !['auto', 'portrait', 'landscape'].includes(value.orientation)) throw new Error('Choose a valid page orientation.')
  const b = value.border
  if (b && (typeof b.enabled !== 'boolean' || !['solid', 'dashed', 'dotted'].includes(b.style)
    || !Number.isFinite(b.width) || b.width < .25 || b.width > 6 || !/^#[0-9a-f]{6}$/i.test(b.color)
    || !Number.isFinite(b.inset) || b.inset < 6 || b.inset > 40)) throw new Error('Check the border style, color, thickness (0.25–6 pt), and inset (6–40 mm).')
  if (value.images) {
    if (typeof value.images !== 'object' || Array.isArray(value.images) || Object.keys(value.images).length > 20) throw new Error('Invalid image positions.')
    for (const [key, p] of Object.entries(value.images)) {
      if (key.length > 300 || !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 400 || Math.abs(p.y) > 400) throw new Error('Image positions must be within 400 mm of the page center.')
    }
  }
  return value
}
export function positionedImage(width: number, height: number, sheetWidth: number, sheetHeight: number, margin: number, position?: { x: number; y: number }) {
  const inset = Math.max(18, margin)
  const scale = Math.min(1, (sheetWidth - 2 * inset) / width, (sheetHeight - 2 * inset) / height)
  width *= scale; height *= scale
  const centerX = (sheetWidth - width) / 2, centerY = (sheetHeight - height) / 2
  const x = Math.max(inset, Math.min(sheetWidth - inset - width, centerX + (position?.x ?? 0) * MM))
  const y = Math.max(inset, Math.min(sheetHeight - inset - height, centerY - (position?.y ?? 0) * MM))
  return { x, y, width, height, offsetX: (x - centerX) / MM, offsetY: (centerY - y) / MM }
}
