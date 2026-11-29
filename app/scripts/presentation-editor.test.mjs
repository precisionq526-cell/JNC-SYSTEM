import assert from 'node:assert/strict'
import test from 'node:test'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import JSZip from 'jszip'
import { typescriptLoader } from './lib/load-typescript.mjs'

globalThis.DOMParser = DOMParser
globalThis.XMLSerializer = XMLSerializer
const { openPresentation, newTextStyle } = await typescriptLoader()('src/lib/editor/presentation-document.ts')
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const ns = `xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"`
const textBox = (id, name, inner, position = '') => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${position}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p>${inner}</a:p></p:txBody></p:sp>`
const transform = '<a:xfrm rot="60000"><a:off x="1000000" y="900000"/><a:ext cx="4900000" cy="1600000"/></a:xfrm>'
const slideXml = (inner, ext = '') => `<p:sld ${ns}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}${ext}</p:spTree></p:cSld></p:sld>`
const relation = (id, kind, part) => `<Relationship Id="${id}" Type="${R}/${kind}" Target="${part}"/>`

async function deckFixture() {
  const zip = new JSZip()
  zip.file('ppt/presentation.xml', `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId7"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`)
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships>' + relation('rId7','slide','slides/slide7.xml') + relation('rId3','slide','slides/slide3.xml') + '</Relationships>')
  const runs = '<a:r><a:rPr sz="3200" b="1"><a:solidFill><a:srgbClr val="102030"/></a:solidFill></a:rPr><a:t>Project</a:t></a:r><a:r><a:rPr i="1"/><a:t> update</a:t></a:r>'
  const picture = `<p:pic><p:nvPicPr><p:cNvPr id="3" name="Photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:srcRect l="10000"/></p:blipFill><p:spPr>${transform}</p:spPr></p:pic>`
  zip.file('ppt/slides/slide7.xml', slideXml(textBox(2,'Title',runs,transform) + picture, '<p:extLst/>'))
  zip.file('ppt/slides/slide3.xml', slideXml(textBox(2,'Subtitle','<a:r><a:t>Next slide</a:t></a:r>',transform)))
  zip.file('ppt/slides/_rels/slide7.xml.rels', '<Relationships>' + relation('rId2','image','../media/example.png') + '</Relationships>')
  zip.file('ppt/media/example.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU0gAAAAASUVORK5CYII=', 'base64'))
  zip.file('ppt/notesSlides/notesSlide7.xml', '<notes>This part stays intact.</notes>')
  return { zip, bytes: await zip.generateAsync({ type:'arraybuffer' }) }
}

test('the canvas reads PowerPoint slide order, dimensions, styled runs and embedded pictures', async () => {
  const { bytes } = await deckFixture()
  const document = await openPresentation(bytes)
  try {
    assert.equal(document.count,2)
    assert.equal(document.width,12192000)
    assert.equal(document.height,6858000)
    const first = await document.slide(0), second = await document.slide(1)
    assert.equal(first.path,'ppt/slides/slide7.xml')
    assert.equal(second.path,'ppt/slides/slide3.xml')
    const [title,image] = first.objects
    assert.equal(title.box.x,1000000)
    assert.equal(title.rotation,1)
    assert.equal(title.paragraphs[0].runs[0].text,'Project')
    assert.equal(title.paragraphs[0].runs[0].style.size,32)
    assert.equal(title.paragraphs[0].runs[0].style.bold,true)
    assert.equal(title.paragraphs[0].runs[1].style.italic,true)
    assert.match(image.image,/^blob:/)
    assert.equal(image.crop[0],.1)
  } finally { document.dispose() }
})

test('edits save as native PPTX runs, a moved picture and an added textbox without altering other package parts', async () => {
  const { zip,bytes } = await deckFixture()
  const document = await openPresentation(bytes)
  try {
    const slide = await document.slide(0)
    const [title,picture] = slide.objects
    const start = title.paragraphs[0].runs[0].id
    const empty = await document.save({ objects:{}, added:[] })
    assert.deepEqual(Buffer.from(await empty.arrayBuffer()),Buffer.from(bytes))
    const edits = {
      objects:{
        [title.id]:{ runs:{ [start]:'Edited\nTitle' }, styles:{ [start]:{ size:38,color:'#5A2030' } } },
        [picture.id]:{ box:{ ...picture.box,x:1700000,width:5900000 } },
      },
      added:[{ id:'new:1',slide:slide.path,box:{ ...title.box,x:2000000 },text:'Added text',style:newTextStyle }],
    }
    const saved = await document.save(edits)
    const unchanged = await document.slide(0)
    assert.equal(unchanged.objects[0].paragraphs[0].runs[0].text,'Project')
    const savedZip = await JSZip.loadAsync(await saved.arrayBuffer())
    for (const part of ['ppt/slides/slide3.xml','ppt/slides/_rels/slide7.xml.rels','ppt/media/example.png','ppt/notesSlides/notesSlide7.xml','ppt/presentation.xml']) {
      assert.deepEqual(await savedZip.file(part).async('uint8array'),await zip.file(part).async('uint8array'),part)
    }
    const result = await openPresentation(await saved.arrayBuffer())
    try {
      const [changed,moved,added] = (await result.slide(0)).objects
      assert.deepEqual(changed.paragraphs[0].runs.map(run=>run.text),['Edited','\n','Title',' update'])
      assert.equal(changed.paragraphs[0].runs.at(-1).style.italic,true)
      assert.equal(changed.paragraphs[0].runs[0].style.color,'#5A2030')
      assert.equal(changed.paragraphs[0].runs[0].style.size,38)
      assert.equal(moved.box.x,1700000)
      assert.equal(moved.box.width,5900000)
      assert.equal(moved.rotation,1)
      assert.equal(added.paragraphs[0].runs[0].text,'Added text')
      assert.match(await savedZip.file(slide.path).async('string'),/id="4" name="Text Box 4"/)
    } finally { result.dispose() }
  } finally { document.dispose() }
})
