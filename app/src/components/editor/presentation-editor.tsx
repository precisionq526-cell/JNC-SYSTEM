'use client'

import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ArrowDownToLine, Bold, ChevronLeft, ChevronRight, Image as ImageIcon, Italic, Printer, Redo2, Save, Type, Underline, Undo2, X } from 'lucide-react'
import { createEditedUpload } from '@/lib/editor/file-types'
import { newTextStyle, openPresentation, type AddedTextBox, type EditableSlide, type ObjectEdits, type PresentationDocument, type PresentationEdits, type SlideBox, type SlideObject, type SlideTextStyle } from '@/lib/editor/presentation-document'
import { DocumentPreview } from '@/components/preview/document-preview'
import { SlideCanvas } from './slide-canvas'
import shell from './editor-shell.module.css'
import styles from './presentation-editor.module.css'

type TextTarget = { object: string; run: string }
type History = { present: PresentationEdits; past: PresentationEdits[]; future: PresentationEdits[]; group?: string }
const empty: PresentationEdits = { objects: {}, added: [] }
const initialHistory = (): History => ({ present: empty, past: [], future: [] })

function addedObject(item: AddedTextBox): SlideObject {
  return {
    id:item.id, label:'Text box', kind:'shape', box:item.box, rotation:0, flipX:false, flipY:false, geometry:'rect',
    strokeWidth:0, anchor:'start', inset:[91440,45720,91440,45720],
    editable:true, movable:true,
    paragraphs:[{ align:'left', runs:[{ id:'text', text:item.text, style:item.style, editable:true }] }],
  }
}

function slideObjects(slide: EditableSlide, edits: PresentationEdits) {
  const objects = slide.objects.map(object => {
    const edit = edits.objects[object.id]
    if (!edit) return object
    const updateParagraphs = (paragraphs: SlideObject['paragraphs']) => paragraphs.map(paragraph => ({
      ...paragraph, runs:paragraph.runs.map(run => ({ ...run, text:edit.runs?.[run.id] ?? run.text,
        style:{ ...run.style, ...edit.styles?.[run.id] } })),
    }))
    return { ...object, box:edit.box ?? object.box, image:edit.picture?.url ?? object.image,
      paragraphs:updateParagraphs(object.paragraphs),
      table:object.table && {
        ...object.table,
        rows:object.table.rows.map(row => ({
          ...row, cells:row.cells.map(cell => ({ ...cell, paragraphs:updateParagraphs(cell.paragraphs) })),
        })),
      },
    }
  })
  return [...objects, ...edits.added.filter(box => box.slide === slide.path).map(addedObject)]
}

function SlidePreviewFallback({ deck, edits, initialIndex, message, retry }: {
  deck: PresentationDocument; edits: PresentationEdits; initialIndex: number; message: string; retry: () => void
}) {
  const [index, setIndex] = useState(initialIndex)
  const result = useSlide(deck, index)
  const slide = result?.slide
  return <section className={styles.previewFallback} aria-label="Slide preview">
    <div className={styles.previewNotice}>
      <div role="status"><strong>Slide preview</strong><p>{message.replace(' Your original file is kept.', '')} This view approximates the printed layout.</p></div>
      <button type="button" className={shell.button} onClick={retry}>Retry PDF preview</button>
    </div>
    {slide ? <SlideCanvas width={deck.width} height={deck.height} displayWidth="100%" background={slide.background}
      backgroundImage={slide.backgroundImage} objects={slideObjects(slide, edits)} />
      : <p role={result?.error ? 'alert' : 'status'}>{result?.error ?? 'Opening slide…'}</p>}
    <div className={styles.paging}>
      <button type="button" aria-label="Previous preview slide" disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronLeft size={17}/></button>
      <span>Slide {index + 1} of {deck.count}</span>
      <button type="button" aria-label="Next preview slide" disabled={index === deck.count - 1} onClick={() => setIndex(index + 1)}><ChevronRight size={17}/></button>
    </div>
  </section>
}

function useSlide(deck: PresentationDocument | null, index: number, visible = true) {
  const [result, setResult] = useState<{ deck: PresentationDocument; index: number; slide?: EditableSlide; error?: string } | null>(null)
  useEffect(() => {
    if (!deck || !visible) return
    let cancelled = false
    void deck.slide(index).then(
      slide => { if (!cancelled) setResult({ deck, index, slide }) },
      error => { if (!cancelled) setResult({ deck, index, error:error instanceof Error ? error.message : 'This slide could not be opened.' }) },
    )
    return () => { cancelled = true }
  }, [deck, index, visible])
  return result?.deck === deck && result?.index === index ? result : null
}

function Thumbnail({ deck, index, active, edits, onChoose }: {
  deck: PresentationDocument; index: number; active: boolean; edits: PresentationEdits; onChoose: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!ref.current || visible) return
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setVisible(true) }, { rootMargin:'120px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [visible])
  useEffect(() => { if (active) ref.current?.scrollIntoView({ block:'nearest', inline:'nearest' }) }, [active])
  const result = useSlide(deck, index, active || visible)
  const slide = result?.slide
  return <button ref={ref} type="button" className={styles.thumbnail} aria-current={active ? 'true' : undefined}
    aria-label={'Go to slide ' + (index + 1)} onClick={onChoose}>
    <span>{index + 1}</span>
    {slide ? <SlideCanvas thumbnail width={deck.width} height={deck.height} displayWidth={120} background={slide.background} backgroundImage={slide.backgroundImage} objects={slideObjects(slide, edits)} />
      : <div className={styles.thumbnailPlaceholder} style={{ aspectRatio: deck.width + ' / ' + deck.height }}>{result?.error ? 'Unavailable' : ''}</div>}
  </button>
}

type Drag = { id: string; box: SlideBox; next: SlideBox; originX: number; originY: number; scale: number; resize: boolean; rotation: number }

export default function PresentationEditor({ file, onSave, onCancel }: { file: File; onSave: (blob: Blob) => Promise<void>; onCancel: () => void }) {
  const [deck, setDeck] = useState<PresentationDocument | null>(null)
  const [index, setIndex] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<TextTarget | null>(null)
  const [formatTarget, setFormatTarget] = useState<TextTarget | null>(null)
  const [history, setHistory] = useState(initialHistory)
  const [preview, setPreview] = useState<File | null>(null)
  const [busy, setBusy] = useState('')
  const [zoom, setZoom] = useState(1)
  const [fit, setFit] = useState({ width:720, height:460 })
  const [error, setError] = useState<string | null>(null)
  const [temporaryBox, setTemporaryBox] = useState<{ id: string; box: SlideBox } | null>(null)
  const drag = useRef<Drag | null>(null)
  const work = useRef<HTMLDivElement>(null)
  const pictureInput = useRef<HTMLInputElement>(null)
  const pictureUrls = useRef(new Set<string>())
  const pictureTarget = useRef<string | null>(null)
  const result = useSlide(deck, index)
  const slide = result?.slide
  const edits = history.present
  const objects = slide ? slideObjects(slide, edits) : []
  const current = objects.find(object => object.id === selected)
  const selectedParagraphs = current?.table
    ? current.table.rows.flatMap(row => row.cells.flatMap(cell => cell.paragraphs))
    : current?.paragraphs ?? []
  const runs = selectedParagraphs.flatMap(paragraph => paragraph.runs)
  const selectedRun = runs.find(run => run.editable && run.id === formatTarget?.run)
    ?? (current?.table ? undefined : runs.find(run => run.editable))
  const displayWidth = deck ? Math.max(200, Math.min(fit.width - 48, (fit.height - 68) * deck.width / deck.height)) * zoom : 0

  useEffect(() => {
    let cancelled = false
    let opened: PresentationDocument | undefined
    void file.arrayBuffer().then(openPresentation).then(document => {
      opened = document
      if (cancelled) document.dispose()
      else setDeck(document)
    }).catch(error => { if (!cancelled) setError(error instanceof Error ? error.message : 'Could not open this PowerPoint file.') })
    return () => { cancelled = true; opened?.dispose() }
  }, [file])

  useEffect(() => {
    if (!work.current) return
    const observer = new ResizeObserver(([entry]) => setFit({ width:entry.contentRect.width, height:entry.contentRect.height }))
    observer.observe(work.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const urls = pictureUrls.current
    return () => { urls.forEach(url => URL.revokeObjectURL(url)); urls.clear() }
  }, [])

  useEffect(() => {
    if (!pictureUrls.current.size) return
    const retained = new Set([history.present, ...history.past, ...history.future]
      .flatMap(state => Object.values(state.objects).flatMap(edit => edit.picture ? [edit.picture.url] : [])))
    for (const url of pictureUrls.current) {
      if (retained.has(url)) continue
      URL.revokeObjectURL(url)
      pictureUrls.current.delete(url)
    }
  }, [history.present, history.past, history.future])

  function choose(next: number) {
    setIndex(next)
    setSelected(null)
    setEditing(null)
    setFormatTarget(null)
    setError(null)
  }

  function remember(update: (state: PresentationEdits) => PresentationEdits, group?: string) {
    setHistory(current => ({
      present:update(current.present), future:[], group,
      past:group && current.group === group ? current.past : [...current.past.slice(-49),current.present],
    }))
  }

  function updateObject(id: string, update: (value: ObjectEdits) => ObjectEdits, group?: string) {
    remember(state => ({ ...state, objects:{ ...state.objects,[id]:update(state.objects[id] ?? {}) } }), group)
  }
  function changeText(object: string, run: string, value: string) {
    const group = object + ':' + run
    if (object.startsWith('new:')) remember(state => ({ ...state, added:state.added.map(box => box.id === object ? { ...box,text:value } : box) }), group)
    else updateObject(object, edit => ({ ...edit,runs:{ ...edit.runs,[run]:value } }), group)
  }
  function changeStyle(patch: Partial<SlideTextStyle>) {
    if (!current || !selectedRun) return
    const id = current.id, run = selectedRun.id
    if (id.startsWith('new:')) remember(state => ({ ...state, added:state.added.map(box => box.id === id ? { ...box,style:{ ...box.style,...patch } } : box) }))
    else updateObject(id, edit => ({ ...edit,styles:{ ...edit.styles,[run]:{ ...edit.styles?.[run],...patch } } }))
  }
  function changeBox(id: string, box: SlideBox) {
    if (id.startsWith('new:')) remember(state => ({ ...state, added:state.added.map(item => item.id === id ? { ...item,box } : item) }))
    else updateObject(id, edit => ({ ...edit,box }))
  }

  function select(id: string | null) {
    if (id === selected) return
    setSelected(id)
    setEditing(null)
    setFormatTarget(null)
  }
  function editRun(object: string, run: string) {
    setSelected(object)
    setEditing({ object,run })
    setFormatTarget({ object,run })
  }
  function finishEdit(object: string, run: string) {
    setEditing(value => value?.object === object && value.run === run ? null : value)
    setHistory(value => ({ ...value,group:undefined }))
  }
  function choosePicture() {
    if (!current?.replaceable || busy) return
    pictureTarget.current = current.id
    pictureInput.current?.click()
  }
  async function replacePicture(file: File, id: string) {
    setBusy('picture')
    setError(null)
    try {
      if (file.size < 1 || file.size > 24_000_000) throw new Error('Choose a PNG or JPEG picture under 24 MB.')
      const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer())
      const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
      const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      if (!png && !jpg) throw new Error('Choose a PNG or JPEG picture.')
      const blob = file.slice(0, file.size, png ? 'image/png' : 'image/jpeg')
      const image = await createImageBitmap(blob).catch(() => { throw new Error('This picture could not be opened. Choose another file.') })
      image.close()
      const url = URL.createObjectURL(blob)
      pictureUrls.current.add(url)
      updateObject(id, edit => ({ ...edit,picture:{ blob,url } }))
    } catch (error) { setError(error instanceof Error ? error.message : 'The picture could not be replaced.') }
    finally { setBusy('') }
  }
  function undo(redo = false) {
    setEditing(null)
    setHistory(current => {
      const previous = (redo ? current.future : current.past).at(-1)
      if (!previous) return current
      return redo
        ? { present:previous,past:[...current.past,current.present],future:current.future.slice(0,-1) }
        : { present:previous,past:current.past.slice(0,-1),future:[...current.future,current.present] }
    })
  }
  function addText() {
    if (!deck || !slide) return
    const id = 'new:' + crypto.randomUUID()
    const item = { id,slide:slide.path,style:newTextStyle,text:'Type here',box:{ x:deck.width*.2,y:deck.height*.28,width:deck.width*.45,height:deck.height*.18 } }
    remember(state => ({ ...state,added:[...state.added,item] }))
    editRun(id,'text')
  }
  function startDrag(event: PointerEvent<HTMLElement>, id: string, box: SlideBox, resize: boolean, rotation: number) {
    if (!deck || busy || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id,box,next:box,originX:event.clientX,originY:event.clientY,scale:deck.width/displayWidth,resize,rotation }
  }
  function moveDrag(event: PointerEvent) {
    const current = drag.current
    if (!current) return
    const dx = (event.clientX-current.originX)*current.scale, dy = (event.clientY-current.originY)*current.scale
    const rad = current.rotation * Math.PI / 180
    const next = current.resize ? {
      ...current.box,
      width:Math.max(100000,current.box.width + dx*Math.cos(rad) + dy*Math.sin(rad)),
      height:Math.max(100000,current.box.height - dx*Math.sin(rad) + dy*Math.cos(rad)),
    } : { ...current.box,x:current.box.x+dx,y:current.box.y+dy }
    current.next = next
    setTemporaryBox({id:current.id,box:next})
  }
  function finishDrag(commit: boolean) {
    const current = drag.current
    drag.current = null
    setTemporaryBox(null)
    if (commit && current && current.next !== current.box) changeBox(current.id,current.next)
  }

  async function exportDeck(action: 'save' | 'download' | 'preview') {
    if (!deck || busy) return
    setEditing(null)
    setBusy(action)
    setError(null)
    try {
      const blob = await deck.save(edits)
      if (action === 'save') await onSave(blob)
      else if (action === 'preview') setPreview(createEditedUpload(file,blob))
      else {
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = file.name.replace(/\.pptx$/i,'-edited.pptx')
        anchor.click()
        setTimeout(() => URL.revokeObjectURL(url), 30000)
      }
    } catch (error) { setError(error instanceof Error ? error.message : 'The edited presentation could not be saved.') }
    finally { setBusy('') }
  }

  return <div className={shell.shell + ' ' + styles.editor} role="dialog" aria-modal="true" aria-label="Presentation editor"
    onPointerMove={moveDrag} onPointerUp={() => finishDrag(true)} onPointerCancel={() => finishDrag(false)} onLostPointerCapture={() => finishDrag(false)}
    onKeyDown={event => {
      const target = event.target as HTMLElement
      if (busy || preview || target.isContentEditable || ['INPUT','SELECT','TEXTAREA'].includes(target.tagName)) return
      if ((event.ctrlKey || event.metaKey) && ['z','y'].includes(event.key.toLowerCase())) {
        event.preventDefault()
        undo(event.shiftKey || event.key.toLowerCase() === 'y')
      } else if (current?.movable && event.key.startsWith('Arrow')) {
        event.preventDefault()
        const step = event.shiftKey ? 95250 : 9525
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        changeBox(current.id,{ ...current.box,x:current.box.x+dx,y:current.box.y+dy })
      }
    }}>
    <header className={shell.header + ' ' + styles.header}>
      <div className={styles.title}><h2 title={file.name}>{file.name}</h2><p>Presentation editor</p></div>
      <div className={styles.actions}>
        <button type="button" className={shell.button} disabled={!deck || !!busy} onClick={() => void exportDeck('download')}><ArrowDownToLine size={16}/> Download PPTX</button>
        <button type="button" className={shell.button} disabled={!!busy} onClick={onCancel}><X size={16}/> Cancel</button>
        <button type="button" className={shell.button + ' ' + shell.primary} disabled={!deck || !!busy} onClick={() => void exportDeck('save')}><Save size={16}/> {busy==='save' ? 'Saving…' : 'Save edits to order'}</button>
      </div>
    </header>
    <div className={styles.ribbon} aria-label="Slide tools">
      <button type="button" title="Undo" aria-label="Undo" disabled={!history.past.length || !!busy} onClick={() => undo()}><Undo2 size={17}/></button>
      <button type="button" title="Redo" aria-label="Redo" disabled={!history.future.length || !!busy} onClick={() => undo(true)}><Redo2 size={17}/></button>
      <span className={styles.separator} />
      <button type="button" disabled={!slide || !!busy} onClick={addText}><Type size={17}/> Add text</button>
      {current?.replaceable && <button type="button" className={styles.replace} disabled={!!busy} onClick={choosePicture}>
        <ImageIcon size={17}/> {busy === 'picture' ? 'Opening picture…' : 'Replace picture'}
      </button>}
      <input ref={pictureInput} type="file" hidden aria-label="Replacement picture" accept="image/png,image/jpeg,.png,.jpg,.jpeg"
        onChange={event => {
          const file = event.currentTarget.files?.[0], id = pictureTarget.current
          event.currentTarget.value = ''
          pictureTarget.current = null
          if (file && id) void replacePicture(file, id)
        }} />
      <span className={styles.separator} />
      <label>Font <select aria-label="Font family" value={selectedRun?.style.font ?? ''} disabled={!selectedRun || !!busy} onChange={event => changeStyle({font:event.target.value})}>
        {[...new Set([selectedRun?.style.font ?? '', 'Arial','Aptos','Calibri','Georgia','Times New Roman','Verdana'])].map(font => <option key={font} value={font}>{font || 'Font'}</option>)}
      </select></label>
      <label>Size <input aria-label="Font size" type="number" min="1" max="400" value={selectedRun?.style.size ?? ''} disabled={!selectedRun || !!busy}
        onChange={event => { const size = event.target.valueAsNumber; if (size >= 1 && size <= 400) changeStyle({size}) }} /></label>
      <button type="button" title="Bold" aria-label="Bold" aria-pressed={selectedRun?.style.bold ?? false} disabled={!selectedRun || !!busy} onClick={() => changeStyle({bold:!selectedRun?.style.bold})}><Bold size={16}/></button>
      <button type="button" title="Italic" aria-label="Italic" aria-pressed={selectedRun?.style.italic ?? false} disabled={!selectedRun || !!busy} onClick={() => changeStyle({italic:!selectedRun?.style.italic})}><Italic size={16}/></button>
      <button type="button" title="Underline" aria-label="Underline" aria-pressed={selectedRun?.style.underline ?? false} disabled={!selectedRun || !!busy} onClick={() => changeStyle({underline:!selectedRun?.style.underline})}><Underline size={16}/></button>
      <label>Color <input aria-label="Text color" type="color" value={selectedRun?.style.color ?? '#000000'} disabled={!selectedRun || !!busy} onChange={event => changeStyle({color:event.target.value})}/></label>
      <button type="button" className={styles.print} disabled={!deck || !!busy} onClick={() => void exportDeck('preview')}><Printer size={17}/> {busy==='preview' ? 'Preparing…' : 'Print preview'}</button>
    </div>
    {(error || result?.error) && <p role="alert" className={shell.error}>{error || result?.error}</p>}
    <div className={styles.workspace}>
      {deck && <nav className={styles.filmstrip} aria-label="Slides">
        <h3>Slides</h3>
        {Array.from({length:deck.count},(_,n) => <Thumbnail key={n} deck={deck} index={n} active={n===index} edits={edits} onChoose={() => { if (!busy) choose(n) }} />)}
      </nav>}
      <main className={styles.stage} ref={work} aria-busy={!result && !error || !!busy}>
        {!slide && !result?.error && !error && <p className={styles.loading} role="status">{deck ? 'Opening slide…' : 'Opening presentation…'}</p>}
        {slide && deck && <div className={styles.canvasWrap}>
          <SlideCanvas width={deck.width} height={deck.height} displayWidth={displayWidth} background={slide.background} backgroundImage={slide.backgroundImage}
            objects={objects.map(object => temporaryBox?.id === object.id ? { ...object,box:temporaryBox.box } : object)}
            selected={selected} editing={editing} disabled={!!busy} onSelect={select} onEdit={editRun} onFinishEdit={finishEdit} onText={changeText} onDrag={startDrag} />
        </div>}
      </main>
    </div>
    <footer className={styles.status}>
      <div className={styles.paging}>
        <button type="button" aria-label="Previous slide" disabled={!deck || index===0 || !!busy} onClick={() => choose(index-1)}><ChevronLeft size={17}/></button>
        <span>{deck ? 'Slide ' + (index+1) + ' of ' + deck.count : 'Slides'}</span>
        <button type="button" aria-label="Next slide" disabled={!deck || index>=deck.count-1 || !!busy} onClick={() => choose(index+1)}><ChevronRight size={17}/></button>
      </div>
      <p>{current?.table ? 'Click a table cell to edit its text.' : current?.replaceable
        ? current.movable ? 'Drag the picture to move it, or drag its corner to resize it.' : 'Use Replace picture to change the selected image.'
        : 'Click text or a table cell to edit. Select a picture to replace it.'}</p>
      <label>Zoom <select aria-label="Zoom" value={zoom} onChange={event => setZoom(Number(event.target.value))}>
        <option value={.75}>75% of fit</option><option value={1}>Fit</option><option value={1.25}>125% of fit</option><option value={1.5}>150% of fit</option><option value={2}>200% of fit</option>
      </select></label>
    </footer>
    {preview && deck && <div className={styles.previewOverlay} role="dialog" aria-modal="true" aria-label="Print preview">
      <section className={styles.previewPanel}>
        <header><h2>Print preview</h2><button type="button" className={shell.button} onClick={() => setPreview(null)}><X size={16}/> Back to editor</button></header>
        <DocumentPreview file={preview} width={960} height={650}
          renderError={(message, retry) => <SlidePreviewFallback deck={deck} edits={edits} initialIndex={index} message={message} retry={retry} />} />
      </section>
    </div>}
  </div>
}
