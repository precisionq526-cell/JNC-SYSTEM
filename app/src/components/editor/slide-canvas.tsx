import { useEffect, useRef, type CSSProperties, type PointerEvent } from 'react'
import { EMU_PER_POINT, type SlideBox, type SlideObject, type SlideTextStyle } from '@/lib/editor/presentation-document'
import styles from './presentation-editor.module.css'

type CanvasProps = {
  width: number
  height: number
  displayWidth: number
  background: string
  backgroundImage?: string
  objects: SlideObject[]
  selected?: string | null
  editing?: { object: string; run: string } | null
  disabled?: boolean
  onSelect?: (id: string | null) => void
  onEdit?: (object: string, run: string) => void
  onText?: (object: string, run: string, value: string) => void
  onDrag?: (event: PointerEvent<HTMLElement>, id: string, box: SlideBox, resize: boolean, rotation: number) => void
}

function EditableRun({ value, onValue, onDone, disabled, style }: {
  value: string; onValue: (text: string) => void; onDone: () => void; disabled?: boolean; style: CSSProperties
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const initial = useRef(value)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.textContent = initial.current
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    range.collapse(false)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
  }, [])
  return <span ref={ref} className={styles.editRun} contentEditable={!disabled ? 'plaintext-only' : false} role="textbox" aria-multiline="true"
    aria-label="Slide text" style={style} spellCheck={false}
    onInput={event => onValue(event.currentTarget.innerText.replace(/\r\n/g, '\n'))}
    onBlur={onDone}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.blur() } }} />
}

function format(style: SlideTextStyle, width: number): CSSProperties {
  return {
    fontSize: style.size * EMU_PER_POINT * 100 / width + 'cqw',
    fontFamily: '"' + style.font.replace(/["\\\r\n]/g, '') + '", Calibri, Arial, sans-serif',
    color: style.color, fontWeight: style.bold ? 700 : 400, fontStyle: style.italic ? 'italic' : 'normal', textDecoration: style.underline ? 'underline' : undefined,
  }
}

export function SlideCanvas({ width, height, displayWidth, background, backgroundImage, objects, selected, editing, disabled, onSelect, onEdit, onText, onDrag }: CanvasProps) {
  const thumbnail = !onSelect
  const pct = (value: number, whole = width) => 100 * value / whole + '%'
  return <div className={styles.slide} data-thumbnail={thumbnail} aria-hidden={thumbnail || undefined}
    style={{ width: displayWidth, aspectRatio: width + ' / ' + height, background, ...(backgroundImage ? { backgroundImage: 'url("' + backgroundImage + '")', backgroundSize: '100% 100%' } : {}) }}
    onPointerDown={event => { if (event.target === event.currentTarget && !disabled) onSelect?.(null) }}>
    {objects.map(object => {
      const { box, rotation, crop } = object, active = selected === object.id
      const selectable = !thumbnail && object.editable && !disabled
      const firstRun = object.paragraphs.flatMap(p => p.runs).find(run => run.editable)
      const border = object.stroke && object.stroke !== 'transparent' ? Math.max(.08, 100 * object.strokeWidth / width) + 'cqw solid ' + object.stroke : undefined
      const corners = object.geometry === 'ellipse' ? '50%' : object.geometry === 'roundRect' ? '12%' : undefined
      const mask = ({ triangle:'polygon(50% 0,100% 100%,0 100%)', rtTriangle:'polygon(0 0,100% 100%,0 100%)',
        diamond:'polygon(50% 0,100% 50%,50% 100%,0 50%)', chevron:'polygon(0 0,74% 0,100% 50%,74% 100%,0 100%,24% 50%)' } as Record<string,string>)[object.geometry]
      const fx = crop ? Math.max(.01, 1 - crop[0] - crop[2]) : 1
      const fy = crop ? Math.max(.01, 1 - crop[1] - crop[3]) : 1
      const textPadding = object.inset.map(v => 100 * v / width + 'cqw')
      return <div key={object.id} className={styles.object} data-selected={active} data-selectable={selectable}
        style={{ left:pct(box.x), top:pct(box.y,height), width:pct(box.width), height:pct(box.height,height), transform:'rotate(' + rotation + 'deg)' }}
        tabIndex={selectable && !active ? 0 : undefined} aria-label={selectable ? object.label : undefined}
        onPointerDown={event => { if (selectable) { event.stopPropagation(); if (!active) onSelect?.(object.id) } }}
        onKeyDown={event => {
          if (!selectable || event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect?.(object.id); if (firstRun) onEdit?.(object.id, firstRun.id) }
        }}>
        <div className={styles.objectArt} style={{ background:object.fill, border, borderRadius:corners, clipPath:mask,
          transform:'scale(' + (object.flipX ? -1 : 1) + ',' + (object.flipY ? -1 : 1) + ')' }}>
          {object.image && (
            // Imported pictures stay in browser-local object URLs.
            // eslint-disable-next-line @next/next/no-img-element
            <img alt="" draggable={false} src={object.image} style={{ width:100/fx+'%', height:100/fy+'%', left:crop ? -100*crop[0]/fx+'%' : 0, top:crop ? -100*crop[1]/fy+'%' : 0 }} />
          )}
        </div>
        {object.table ? <table className={styles.slideTable}><tbody>
          {object.table.map((row, n) => <tr key={n}>{row.map((value, column) => <td key={column}>{value}</td>)}</tr>)}
        </tbody></table> : object.kind === 'unsupported' && <span className={styles.retained}>Embedded object</span>}
        {object.paragraphs.length > 0 && <div className={styles.textBody}
          style={{ justifyContent:object.anchor, padding:[textPadding[1],textPadding[2],textPadding[3],textPadding[0]].join(' ') }}>
          {object.paragraphs.map((paragraph, row) => <div className={styles.paragraph} key={row} style={{ textAlign:paragraph.align }}>
            {paragraph.bullet && <span style={format(paragraph.runs[0]?.style ?? {size:18,font:'Arial',color:'#000000',bold:false,italic:false,underline:false}, width)}>{paragraph.bullet}{' '}</span>}
            {paragraph.runs.map(run => editing?.object === object.id && editing.run === run.id ? <EditableRun key={run.id} value={run.text} style={format(run.style,width)}
              disabled={disabled} onValue={value => onText?.(object.id,run.id,value)} onDone={() => onEdit?.(object.id,'')} />
              : <span key={run.id} className={selectable && run.editable ? styles.targetRun : undefined} style={format(run.style,width)}
                onClick={() => { if (selectable && run.editable) onEdit?.(object.id,run.id) }}>{run.text || (active && run.editable ? '\u00a0' : '')}</span>)}
          </div>)}
        </div>}
        {active && object.movable && !thumbnail && <div className={styles.handles}>
          <button type="button" className={styles.move} aria-label="Drag to move object" disabled={disabled}
            onPointerDown={event => onDrag?.(event, object.id, box, false, rotation)}>Move</button>
          <button type="button" className={styles.resize} aria-label="Drag to resize object" disabled={disabled}
            onPointerDown={event => onDrag?.(event, object.id, box, true, rotation)} />
        </div>}
      </div>
    })}
  </div>
}
