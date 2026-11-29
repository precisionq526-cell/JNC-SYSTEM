import JSZip from 'jszip'
import { OFFICE_MIME } from './file-types'

const P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const XML = 'http://www.w3.org/XML/1998/namespace'
const EMU_PER_POINT = 12700

export type SlideBox = { x: number; y: number; width: number; height: number }
export type SlideTextStyle = { size: number; font: string; color: string; bold: boolean; italic: boolean; underline: boolean }
type TextRun = { id: string; text: string; style: SlideTextStyle; editable: boolean }
type Paragraph = { runs: TextRun[]; align: 'left' | 'center' | 'right' | 'justify'; bullet?: string }
export type SlideObject = {
  id: string
  label: string
  kind: 'shape' | 'picture' | 'unsupported'
  box: SlideBox
  rotation: number
  flipX: boolean
  flipY: boolean
  geometry: string
  fill?: string
  stroke?: string
  strokeWidth: number
  image?: string
  crop?: [number, number, number, number]
  paragraphs: Paragraph[]
  inset: [number, number, number, number]
  anchor: 'start' | 'center' | 'end'
  editable: boolean
  movable: boolean
  table?: string[][]
}
export type EditableSlide = { path: string; objects: SlideObject[]; background: string; backgroundImage?: string; complex: boolean }
export type ObjectEdits = {
  box?: SlideBox
  runs?: Record<string, string>
  styles?: Record<string, Partial<SlideTextStyle>>
}
export type AddedTextBox = { id: string; slide: string; box: SlideBox; text: string; style: SlideTextStyle }
export type PresentationEdits = { objects: Record<string, ObjectEdits>; added: AddedTextBox[] }

const elements = (node?: Node | null) => Array.from(node?.childNodes ?? []).filter((child): child is Element => child.nodeType === 1)
const child = (node: Node | null | undefined, namespace: string, name: string) =>
  elements(node).find(el => el.namespaceURI === namespace && el.localName === name)
const descendants = (node: Document | Element | undefined, namespace: string, name: string) =>
  Array.from(node?.getElementsByTagNameNS(namespace, name) ?? [])
const num = (node: Element | undefined, attribute: string, fallback = 0) => {
  const value = node?.getAttribute(attribute)
  return value && Number.isFinite(Number(value)) ? Number(value) : fallback
}
const enabled = (node: Element | undefined, attribute: string) => ['1', 'true'].includes(node?.getAttribute(attribute) ?? '')
const hex = (value?: string | null) => value && /^#?[a-f\d]{6}$/i.test(value) ? '#' + value.replace(/^#/, '') : undefined
const rect = (xfrm?: Element): SlideBox | undefined => {
  const off = child(xfrm, A, 'off'), ext = child(xfrm, A, 'ext')
  if (!off || !ext) return undefined
  return { x: num(off, 'x'), y: num(off, 'y'), width: Math.max(1, num(ext, 'cx')), height: Math.max(1, num(ext, 'cy')) }
}
function readXml(xml: string) {
  if (xml.length > 10_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('This presentation contains an unsupported XML part.')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (!doc.documentElement || doc.getElementsByTagName('parsererror').length) throw new Error('This presentation contains invalid XML.')
  return doc
}
function relatedPart(path: string, target: string) {
  if (!target || /[:?#\\]/.test(target)) return undefined
  const result = target.startsWith('/') ? [] : path.split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!result.length) return undefined
      result.pop()
    } else result.push(part)
  }
  const resolved = result.join('/')
  return resolved.startsWith('ppt/') ? resolved : undefined
}

const baseColors: Record<string, string> = {
  dk1: '#000000', lt1: '#FFFFFF', dk2: '#172842', lt2: '#F2F5F8',
  accent1: '#4472C4', accent2: '#ED7D31', accent3: '#A5A5A5', accent4: '#FFC000', accent5: '#5B9BD5', accent6: '#70AD47',
}
const defaults: SlideTextStyle = { size: 18, font: 'Arial', color: '#000000', bold: false, italic: false, underline: false }
export const newTextStyle: SlideTextStyle = { ...defaults, color: '#172842', size: 24 }
type Theme = { colors: Record<string, string>; fonts: Record<string, string>; mapping: Record<string, string> }

function color(node: Element | undefined, theme: Theme, placeholder?: string) {
  if (!node) return undefined
  const value = node.getAttribute('val')
  if (node.localName === 'srgbClr') return hex(value)
  if (node.localName === 'sysClr') return hex(node.getAttribute('lastClr'))
  if (node.localName !== 'schemeClr') return undefined
  if (value === 'phClr') return placeholder
  return theme.colors[theme.mapping[value ?? ''] || value || '']
}
function fill(node: Element | undefined, theme: Theme, placeholder?: string): string | undefined {
  if (child(node, A, 'noFill')) return 'transparent'
  const solid = child(node, A, 'solidFill')
  if (solid) return color(elements(solid)[0], theme, placeholder)
  const gradient = child(node, A, 'gradFill')
  if (!gradient) return undefined
  const stops = elements(child(gradient, A, 'gsLst')).flatMap(stop => {
    const selected = color(elements(stop)[0], theme, placeholder)
    return selected ? [selected + ' ' + Math.min(100, Math.max(0, num(stop, 'pos') / 1000)) + '%'] : []
  })
  if (stops.length < 2) return stops[0]?.split(' ')[0]
  return 'linear-gradient(' + (num(child(gradient, A, 'lin'), 'ang') / 60000 + 90) + 'deg,' + stops.join(',') + ')'
}
function fontStyle(inherited: SlideTextStyle, node: Element | undefined, theme: Theme): SlideTextStyle {
  const font = child(node, A, 'latin')?.getAttribute('typeface')
  return {
    size: Math.max(1, Math.min(400, num(node, 'sz', inherited.size * 100) / 100)),
    font: (font ? theme.fonts[font] || font : inherited.font).slice(0, 100),
    color: hex(fill(node, theme)) ?? inherited.color,
    bold: node?.hasAttribute('b') ? enabled(node, 'b') : inherited.bold,
    italic: node?.hasAttribute('i') ? enabled(node, 'i') : inherited.italic,
    underline: node?.hasAttribute('u') ? node.getAttribute('u') !== 'none' : inherited.underline,
  }
}
function placeholder(shape?: Element) {
  const nv = elements(shape).find(node => node.namespaceURI === P && node.localName.startsWith('nv'))
  return child(child(nv, P, 'nvPr'), P, 'ph')
}
function corresponding(shape: Element, tree?: Element) {
  const ph = placeholder(shape)
  if (!ph) return undefined
  const candidates = elements(tree).filter(node => !!placeholder(node))
  const index = ph.getAttribute('idx'), type = ph.getAttribute('type') || 'body'
  return candidates.find(node => index && placeholder(node)?.getAttribute('idx') === index)
    ?? candidates.find(node => (placeholder(node)?.getAttribute('type') || 'body') === type)
}

function make(parent: Element, ns: string, name: string, attributes: Record<string, string | number> = {}, before?: Node | null) {
  const node = parent.ownerDocument.createElementNS(ns, (ns === P ? 'p:' : 'a:') + name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  parent.insertBefore(node, before ?? null)
  return node
}
function setBox(pp: Element, box: SlideBox) {
  if (![box.x, box.y, box.width, box.height].every(n => Number.isFinite(n) && Math.abs(n) <= 200_000_000)
    || box.width < 1 || box.height < 1) throw new Error('The object size or position is outside the supported range.')
  const xfrm = child(pp, A, 'xfrm') ?? make(pp, A, 'xfrm', {}, pp.firstChild)
  const off = child(xfrm, A, 'off') ?? make(xfrm, A, 'off', {}, xfrm.firstChild)
  const ext = child(xfrm, A, 'ext') ?? make(xfrm, A, 'ext', {}, off.nextSibling)
  for (const [node, name, value] of [[off, 'x', box.x], [off, 'y', box.y], [ext, 'cx', box.width], [ext, 'cy', box.height]] as const) {
    node.setAttribute(name, String(Math.round(value)))
  }
}
function replaceRunText(run: Element, textNode: Element, value: string) {
  if (value.length > 20000 || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(value)) throw new Error('The slide text contains unsupported characters or is too long.')
  const [first, ...lines] = value.split(/\r\n?|\n/)
  textNode.textContent = first
  textNode.setAttributeNS(XML, 'xml:space', 'preserve')
  const paragraph = run.parentNode as Element
  const anchor = run.nextSibling
  for (const line of lines) {
    const br = make(paragraph, A, 'br', {}, anchor)
    const props = child(run, A, 'rPr')
    if (props) br.appendChild(props.cloneNode(true))
    const nextRun = run.cloneNode(true) as Element
    child(nextRun, A, 't')!.textContent = line
    paragraph.insertBefore(nextRun, anchor)
  }
}
function writeStyle(run: Element, style: Partial<SlideTextStyle>) {
  const props = child(run, A, 'rPr') ?? make(run, A, 'rPr', {}, run.firstChild)
  if (style.size !== undefined) {
    if (!Number.isFinite(style.size) || style.size < 1 || style.size > 400) throw new Error('Choose a font size between 1 and 400 points.')
    props.setAttribute('sz', String(Math.round(style.size * 100)))
  }
  if (style.bold !== undefined) props.setAttribute('b', style.bold ? '1' : '0')
  if (style.italic !== undefined) props.setAttribute('i', style.italic ? '1' : '0')
  if (style.underline !== undefined) props.setAttribute('u', style.underline ? 'sng' : 'none')
  if (style.color !== undefined && hex(style.color)) {
    for (const node of elements(props)) if (['solidFill', 'noFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'].includes(node.localName)) props.removeChild(node)
    const anchor = elements(props).find(node => node.localName !== 'ln')
    make(make(props, A, 'solidFill', {}, anchor), A, 'srgbClr', { val: style.color.replace('#', '') })
  }
  if (style.font && style.font.length <= 100) {
    const latin = child(props, A, 'latin') ?? make(props, A, 'latin', {}, elements(props).find(node =>
      ['ea', 'cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst'].includes(node.localName)))
    latin.setAttribute('typeface', style.font)
  }
}

export async function openPresentation(data: ArrayBuffer) {
  const zip = await JSZip.loadAsync(data)
  const parsed = new Map<string, Promise<Document | undefined>>()
  const imageCache = new Map<string, Promise<string | undefined>>()
  const xml = (path?: string): Promise<Document | undefined> => {
    if (!path) return Promise.resolve(undefined)
    if (!parsed.has(path)) parsed.set(path, (async () => {
      const part = zip.file(path)
      return part ? readXml(await part.async('string')) : undefined
    })())
    return parsed.get(path)!
  }
  const rels = async (path: string) => {
    const index = path.lastIndexOf('/')
    const doc = await xml(path.slice(0, index + 1) + '_rels/' + path.slice(index + 1) + '.rels')
    return elements(doc?.documentElement).flatMap(item => {
      const part = item.getAttribute('TargetMode') !== 'External' && relatedPart(path, item.getAttribute('Target') ?? '')
      return part ? [{ id: item.getAttribute('Id'), type: item.getAttribute('Type'), part }] : []
    })
  }
  const presentation = await xml('ppt/presentation.xml')
  if (!presentation) throw new Error('This file does not contain a PowerPoint presentation.')
  const size = child(presentation.documentElement, P, 'sldSz')
  const width = num(size, 'cx', 12192000), height = num(size, 'cy', 6858000)
  if (width < 1 || height < 1 || width > 40_000_000 || height > 40_000_000) throw new Error('This presentation uses an unsupported slide size.')
  const relationships = await rels('ppt/presentation.xml')
  const slideIds = descendants(presentation, P, 'sldId')
  const slidePaths = slideIds.map(item => relationships.find(rel => rel.id === item.getAttributeNS(R, 'id') && rel.type?.endsWith('/slide'))?.part)
  if (!slidePaths.length || slidePaths.some(path => !path) || new Set(slidePaths).size !== slidePaths.length) throw new Error('The presentation slide list is incomplete.')
  if (slidePaths.length > 300) throw new Error('Open a presentation with up to 300 slides.')
  const slideCache = new Map<number, Promise<EditableSlide>>()
  const loadImage = (path?: string): Promise<string | undefined> => {
    if (!path) return Promise.resolve(undefined)
    if (!imageCache.has(path)) imageCache.set(path, (async () => {
      const type = /\.(png|jpg|jpeg|gif|webp|bmp)$/i.exec(path)?.[1].toLowerCase()
      const file = type && zip.file(path)
      if (!file) return undefined
      const bytes = await file.async('arraybuffer')
      if (bytes.byteLength > 24_000_000) return undefined
      return URL.createObjectURL(new Blob([bytes], { type: 'image/' + (type === 'jpg' ? 'jpeg' : type) }))
    })())
    return imageCache.get(path)!
  }

  async function inspect(index: number, archive = zip, withImages = true) {
    const path = slidePaths[index]!
    const part = archive.file(path)
    if (!part) throw new Error('A slide is missing from the presentation.')
    const doc = withImages ? (await xml(path))! : readXml(await part.async('string'))
    const slideRels = await rels(path)
    const layoutPath = slideRels.find(r => r.type?.endsWith('/slideLayout'))?.part
    const layoutRels = layoutPath ? await rels(layoutPath) : []
    const masterPath = layoutRels.find(r => r.type?.endsWith('/slideMaster'))?.part
    const masterRels = masterPath ? await rels(masterPath) : []
    const themePath = masterRels.find(r => r.type?.endsWith('/theme'))?.part
    const [layout, master, themeDoc] = await Promise.all([xml(layoutPath), xml(masterPath), xml(themePath)])
    const treeFor = (document?: Document) => child(child(document?.documentElement, P, 'cSld'), P, 'spTree')
    const tree = treeFor(doc), layoutTree = treeFor(layout), masterTree = treeFor(master)
    if (!tree) throw new Error('This slide contains no shape tree.')
    const theme: Theme = { colors: { ...baseColors }, fonts: {}, mapping: { bg1: 'lt1', bg2: 'lt2', tx1: 'dk1', tx2: 'dk2' } }
    for (const item of elements(descendants(themeDoc, A, 'clrScheme')[0])) {
      const resolved = color(elements(item)[0], theme)
      if (resolved) theme.colors[item.localName] = resolved
    }
    for (const [prefix, name] of [['+mj-lt', 'majorFont'], ['+mn-lt', 'minorFont']]) {
      const font = child(descendants(themeDoc, A, name)[0], A, 'latin')?.getAttribute('typeface')
      if (font) theme.fonts[prefix] = font
    }
    for (const node of [descendants(master, P, 'clrMap')[0], descendants(layout, A, 'overrideClrMapping')[0], descendants(doc, A, 'overrideClrMapping')[0]]) {
      for (const attr of Array.from(node?.attributes ?? [])) theme.mapping[attr.name] = attr.value
    }
    const themeFills = elements(descendants(themeDoc, A, 'fillStyleLst')[0])
    const themeBackgrounds = elements(descendants(themeDoc, A, 'bgFillStyleLst')[0])
    const fillReference = (reference?: Element) => {
      const n = num(reference, 'idx'), placeholderColor = color(elements(reference)[0], theme)
      const source = n >= 1001 ? themeBackgrounds[n - 1001] : themeFills[n - 1]
      if (!source) return undefined
      if (source.localName === 'solidFill') return color(elements(source)[0], theme, placeholderColor)
      return undefined
    }
    const source = new Map<string, { properties: Element; runs: Map<string, { run: Element; text: Element }>; original: SlideObject }>()
    let complex = false
    async function objectsAt(root: Element, links: typeof slideRels, key: string, isSlide: boolean,
      mapBox: (box: SlideBox) => SlideBox = box => box, grouped = false): Promise<SlideObject[]> {
      const result: SlideObject[] = []
      for (const [position, shape] of elements(root).entries()) {
        if (shape.namespaceURI !== P || !['sp', 'pic', 'cxnSp', 'graphicFrame', 'grpSp'].includes(shape.localName)) continue
        const id = key + '/' + position
        const properties = child(shape, P, 'spPr')
        const tfm = child(properties, A, 'xfrm') ?? child(shape, P, 'xfrm')
        if (shape.localName === 'grpSp') {
          const gt = child(child(shape, P, 'grpSpPr'), A, 'xfrm'), group = rect(gt)
          const start = child(gt, A, 'chOff'), extent = child(gt, A, 'chExt')
          if (!group || !extent) { complex = true; continue }
          const xRatio = group.width / Math.max(1, num(extent, 'cx', group.width))
          const yRatio = group.height / Math.max(1, num(extent, 'cy', group.height))
          if (num(gt, 'rot') || enabled(gt, 'flipH') || enabled(gt, 'flipV')) complex = true
          result.push(...await objectsAt(shape, links, id, isSlide, box => mapBox({
            x: group.x + (box.x - num(start, 'x')) * xRatio,
            y: group.y + (box.y - num(start, 'y')) * yRatio,
            width: box.width * xRatio, height: box.height * yRatio,
          }), true))
          continue
        }
        const layoutShape = isSlide ? corresponding(shape, layoutTree) : undefined
        const masterShape = corresponding(layoutShape ?? shape, masterTree)
        const fallbackShapes = [layoutShape, masterShape]
        const fallback = fallbackShapes.map(shape => child(shape, P, 'spPr'))
        const original = rect(tfm) ?? fallback.map(node => rect(child(node, A, 'xfrm'))).find(Boolean)
        if (!original) { complex = true; continue }
        const nv = elements(shape).find(el => el.localName.startsWith('nv'))
        const metadata = child(nv, P, 'cNvPr')
        if (enabled(metadata, 'hidden')) continue
        const body = child(shape, P, 'txBody')
        const bodyProps = child(body, A, 'bodyPr')
        const isPicture = shape.localName === 'pic'
        const isFrame = shape.localName === 'graphicFrame'
        const table = descendants(shape, A, 'tbl')[0]
        if (isFrame || shape.localName === 'cxnSp' || child(properties, A, 'custGeom')) complex = true
        const style = child(shape, P, 'style')
        const geometry = child(properties, A, 'prstGeom')?.getAttribute('prst') || 'rect'
        const stroke = child(properties, A, 'ln')
        const textRef = child(style, A, 'fontRef')
        const ph = placeholder(shape)
        const inheriting = ['title', 'ctrTitle'].includes(ph?.getAttribute('type') ?? '') ? 'titleStyle' : ph ? 'bodyStyle' : 'otherStyle'
        const masterDefault = child(descendants(master, P, 'txStyles')[0], P, inheriting)
        const runs = new Map<string, { run: Element; text: Element }>()
        const paragraphs = elements(body).filter(el => el.namespaceURI === A && el.localName === 'p').map((paragraph, row) => {
          const local = child(paragraph, A, 'pPr')
          const level = 'lvl' + (num(local, 'lvl') + 1) + 'pPr'
          const masterStyle = child(masterDefault, A, level)
          const inheritedLayers = [...fallbackShapes].reverse().flatMap(shape => {
            const tx = child(shape, P, 'txBody')
            const ls = child(child(tx, A, 'lstStyle'), A, level)
            const first = child(child(tx, A, 'p'), A, 'pPr')
            return [ls, first]
          })
          const layers = [masterStyle, ...inheritedLayers, child(child(body, A, 'lstStyle'), A, level), local]
          const refFont = textRef?.getAttribute('idx') === 'major' ? '+mj-lt' : '+mn-lt'
          const base = { ...defaults, color: color(elements(textRef)[0], theme) ?? theme.colors[theme.mapping.tx1] ?? defaults.color,
            font: theme.fonts[refFont] ?? defaults.font, size: inheriting === 'titleStyle' ? 32 : defaults.size }
          const paraStyle = layers.reduce((prior, layer) => fontStyle(prior, child(layer, A, 'defRPr'), theme), base)
          const lastWith = (attribute: string) => layers.findLast(el => el?.hasAttribute(attribute))?.getAttribute(attribute)
          const align = ({ ctr:'center', r:'right', just:'justify' } as const)[lastWith('algn') as 'ctr' | 'r' | 'just'] ?? 'left'
          const bullets = layers.flatMap(layer => elements(layer).filter(el => ['buNone','buChar','buAutoNum'].includes(el.localName))).at(-1)
          const segments = elements(paragraph).flatMap((run, column) => {
            const rid = row + ':' + column
            if (run.localName === 'br') return [{ id: rid, text: '\n', style: paraStyle, editable: false }]
            const text = child(run, A, 't')
            if (!text) return []
            const editable = isSlide && run.localName === 'r'
            if (editable) runs.set(rid, { run, text })
            return [{ id: rid, text: text.textContent ?? '', style: fontStyle(paraStyle, child(run, A, 'rPr'), theme), editable }]
          })
          return { align, runs: segments, bullet: bullets?.localName === 'buChar' ? bullets.getAttribute('char') || '•' : bullets?.localName === 'buAutoNum' ? String(row + 1) + '.' : undefined }
        })
        const blipFill = child(shape, P, 'blipFill') ?? child(properties, A, 'blipFill')
        const imageId = child(blipFill, A, 'blip')?.getAttributeNS(R, 'embed')
        const image = withImages && imageId ? await loadImage(links.find(item => item.id === imageId)?.part) : undefined
        if (withImages && isPicture && !image) complex = true
        const srcRect = child(blipFill, A, 'srcRect')
        const bodyLayers = [bodyProps, ...fallbackShapes.map(shape => child(child(shape, P, 'txBody'), A, 'bodyPr'))]
        const bodyAttr = (name: string) => bodyLayers.find(layer => layer?.hasAttribute(name))?.getAttribute(name)
        const inset = ['lIns', 'tIns', 'rIns', 'bIns'].map((name, i) => {
          const val = bodyAttr(name)
          return val !== undefined && val !== null && Number.isFinite(Number(val)) ? Number(val) : i % 2 ? 45720 : 91440
        }) as SlideObject['inset']
        const item: SlideObject = {
          id, label: metadata?.getAttribute('name') || (isPicture ? 'Picture' : isFrame ? 'Embedded object' : 'Shape ' + (position + 1)),
          kind: isFrame ? 'unsupported' : isPicture ? 'picture' : 'shape',
          box: mapBox(original), rotation: num(tfm, 'rot') / 60000, flipX: enabled(tfm, 'flipH'), flipY: enabled(tfm, 'flipV'),
          geometry, fill: fill(properties, theme) ?? fallback.map(node => fill(node, theme)).find(Boolean) ?? fillReference(child(style, A, 'fillRef')),
          stroke: fill(stroke, theme), strokeWidth: num(stroke, 'w', 12700),
          image, crop: srcRect ? ['l','t','r','b'].map(name => num(srcRect, name) / 100000) as SlideObject['crop'] : undefined,
          paragraphs, inset, anchor: bodyAttr('anchor') === 'ctr' ? 'center' : bodyAttr('anchor') === 'b' ? 'end' : 'start',
          editable: withImages && isSlide && (!!runs.size || !!properties && !grouped),
          movable: isSlide && !!properties && !grouped,
        }
        if (table) {
          item.label = 'Table'
          item.table = descendants(table, A, 'tr').map(row => elements(row).filter(cell => cell.localName === 'tc')
            .map(cell => descendants(cell, A, 't').map(text => text.textContent).join(' ')))
        }
        if (isSlide && properties) source.set(id, { properties, runs, original: item })
        result.push(item)
      }
      return result
    }

    const backgroundParts = [[doc, slideRels], [layout, layoutRels], [master, masterRels]] as const
    let background = theme.colors[theme.mapping.bg1] ?? '#FFFFFF'
    let backgroundImage: string | undefined
    for (const [document, links] of backgroundParts) {
      const bg = child(child(document?.documentElement, P, 'cSld'), P, 'bg')
      if (!bg) continue
      const bgProps = child(bg, P, 'bgPr'), ref = child(bg, P, 'bgRef')
      background = fill(bgProps, theme) ?? fillReference(ref) ?? color(elements(ref)[0], theme) ?? background
      const imageId = child(child(bgProps, A, 'blipFill'), A, 'blip')?.getAttributeNS(R, 'embed')
      if (withImages && imageId) backgroundImage = await loadImage(links.find(rel => rel.id === imageId)?.part)
      if (imageId && !backgroundImage && withImages) complex = true
      break
    }
    const inherited: SlideObject[] = []
    if (withImages && doc.documentElement.getAttribute('showMasterSp') !== '0') {
      for (const [root, links, name] of [[masterTree, masterRels, 'master'], [layoutTree, layoutRels, 'layout']] as const) {
        if (!root) continue
        inherited.push(...(await objectsAt(root, links, name, false)).filter(item => {
          const node = elements(root)[Number(item.id.split('/')[1])]
          return !placeholder(node)
        }))
      }
    }
    const slide = { path, background, backgroundImage, objects: [...inherited, ...await objectsAt(tree, slideRels, path, true)], complex }
    return { slide, doc, tree, source }
  }

  return {
    width, height, count: slidePaths.length,
    slide(index: number) {
      if (!slideCache.has(index)) slideCache.set(index, inspect(index).then(result => result.slide))
      return slideCache.get(index)!
    },
    dispose() {
      for (const resource of imageCache.values()) void resource.then(url => { if (url) URL.revokeObjectURL(url) }).catch(() => {})
      slideCache.clear()
    },
    async save(edits: PresentationEdits) {
      const changes = Object.entries(edits.objects)
      if (!changes.length && !edits.added.length) return new Blob([data], { type: OFFICE_MIME.pptx })
      const output = await JSZip.loadAsync(data)
      const serializer = new XMLSerializer()
      for (const [index, path] of slidePaths.entries()) {
        const objectEdits = changes.filter(([id]) => id.startsWith(path + '/'))
        const inserted = edits.added.filter(item => item.slide === path)
        if (!objectEdits.length && !inserted.length) continue
        const { doc, tree, source } = await inspect(index, output, false)
        for (const [id, edit] of objectEdits) {
          const object = source.get(id)
          if (!object) throw new Error('A changed object could not be found in the original slide.')
          if (edit.box) {
            if (!object.original.movable) throw new Error('Grouped objects can be edited in place. Move the group in PowerPoint.')
            setBox(object.properties, edit.box)
          }
          for (const runId of new Set([...Object.keys(edit.runs ?? {}), ...Object.keys(edit.styles ?? {})])) {
            const run = object.runs.get(runId)
            if (!run) throw new Error('An edited text segment could not be found in the original slide.')
            if (edit.styles?.[runId]) writeStyle(run.run, edit.styles[runId])
            if (edit.runs?.[runId] !== undefined) replaceRunText(run.run, run.text, edit.runs[runId])
          }
        }
        let lastId = descendants(doc, P, 'cNvPr').reduce((max, node) => Math.max(max, num(node, 'id')), 0)
        for (const box of inserted) {
          const shape = make(tree, P, 'sp', {}, child(tree, P, 'extLst'))
          const nv = make(shape, P, 'nvSpPr')
          make(nv, P, 'cNvPr', { id: ++lastId, name: 'Text Box ' + lastId })
          make(nv, P, 'cNvSpPr', { txBox: 1 })
          make(nv, P, 'nvPr')
          const props = make(shape, P, 'spPr')
          setBox(props, box.box)
          make(make(props, A, 'prstGeom', { prst: 'rect' }), A, 'avLst')
          make(props, A, 'noFill')
          const body = make(shape, P, 'txBody')
          make(body, A, 'bodyPr', { wrap: 'square' })
          make(body, A, 'lstStyle')
          const run = make(make(body, A, 'p'), A, 'r')
          const text = make(run, A, 't')
          writeStyle(run, box.style)
          replaceRunText(run, text, box.text)
        }
        output.file(path!, serializer.serializeToString(doc))
      }
      return output.generateAsync({ type: 'blob', mimeType: OFFICE_MIME.pptx, compression: 'DEFLATE' })
    },
  }
}

export type PresentationDocument = Awaited<ReturnType<typeof openPresentation>>
export { EMU_PER_POINT }
