'use client'
import { readPageLayout, imageLayoutKey, type PageLayout } from '@/lib/printing/page-layout'
import { getFileEditorKind } from '@/lib/editor/file-types'

export function PrintLayoutControls({ value, file, onChange }: { value?: string; file?: File; onChange: (value: string) => void }) {
  const layout = readPageLayout(value)
  const border = layout.border ?? { enabled: false, style: 'solid', width: 1, color: '#000000', inset: 6 }
  const save = (patch: Partial<PageLayout>) => onChange(JSON.stringify({ ...layout, ...patch }))
  const image = file && getFileEditorKind(file.name) === 'image' ? imageLayoutKey(file.name, file.size) : null
  const position = image ? layout.images?.[image] ?? { x: 0, y: 0 } : { x: 0, y: 0 }
  const move = (x: number, y: number) => image && save({ images: { ...layout.images, [image]: { x: Math.max(-400, Math.min(400, x)), y: Math.max(-400, Math.min(400, y)) } } })
  return <fieldset className="print-layout-controls"><legend>Paper layout</legend>
    <label className="field">Orientation<select value={layout.orientation ?? 'auto'} onChange={e => save({ orientation: e.target.value as PageLayout['orientation'] })}><option value="auto">Keep document orientation</option><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
    <label className="sop-check"><input type="checkbox" checked={border.enabled} onChange={e => save({ border: { ...border, enabled: e.target.checked } })} />Page border</label>
    {border.enabled && <div className="layout-control-grid">
      <label className="field">Style<select value={border.style} onChange={e => save({ border: { ...border, style: e.target.value as typeof border.style } })}><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></label>
      <label className="field">Color<input type="color" value={border.color} onChange={e => save({ border: { ...border, color: e.target.value } })} /></label>
      <label className="field">Thickness (pt)<input type="number" min=".25" max="6" step=".25" value={border.width} onChange={e => { const width = Number(e.target.value); if (width >= .25 && width <= 6) save({ border: { ...border, width } }) }} /></label>
      <label className="field">Inset (mm)<input type="number" min="6" max="40" value={border.inset} onChange={e => { const inset = Number(e.target.value); if (inset >= 6 && inset <= 40) save({ border: { ...border, inset } }) }} /></label>
      <small>Keep the inset at least as large as your printer’s required margin.</small>
    </div>}
    {image && <div><strong>Image position</strong><p className="helper-note">Drag on the preview, use the arrows (1 mm), or enter offsets from the page center. The image stays inside the printable area and keeps its proportions.</p>
      <div className="layout-control-grid"><label className="field">Horizontal (mm)<input type="number" min="-400" max="400" step=".5" value={position.x} onChange={e => move(Number(e.target.value), position.y)} /></label><label className="field">Vertical (mm)<input type="number" min="-400" max="400" step=".5" value={position.y} onChange={e => move(position.x, Number(e.target.value))} /></label></div>
      <div className="image-position-arrows">{([['Left', -1, 0], ['Up', 0, -1], ['Down', 0, 1], ['Right', 1, 0]] as const).map(([label, x, y]) => <button key={label} type="button" className="button button-outline" aria-label={`Move image ${label.toLowerCase()}`} onClick={() => move(position.x + x, position.y + y)}>{label}</button>)}<button type="button" className="button button-outline" onClick={() => move(0, 0)}>Center</button></div>
    </div>}
  </fieldset>
}
