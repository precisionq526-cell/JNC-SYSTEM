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

test('editing a table and replacing a shared picture preserves native cells and the other picture', async () => {
  const { zip } = await deckFixture()
  const path = 'ppt/slides/slide7.xml'
  const original = await zip.file(path).async('string')
  const picture = original.match(/<p:pic>.*?<\/p:pic>/)[0]
  const cell = text => '<a:tc><a:txBody><a:bodyPr/><a:p>' + text + '</a:p></a:txBody><a:tcPr/></a:tc>'
  const table = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Register table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
    + '<p:xfrm><a:off x="1000000" y="3200000"/><a:ext cx="5000000" cy="1600000"/></p:xfrm>'
    + '<a:graphic><a:graphicData uri="' + A + '/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="1500000"/><a:gridCol w="3500000"/></a:tblGrid>'
    + '<a:tr h="600000"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:rPr b="1"/><a:t>Header</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc><a:tc hMerge="1"/></a:tr>'
    + '<a:tr h="1000000">' + cell('<a:r><a:t>0x03</a:t></a:r>') + cell('<a:endParaRPr sz="1400"/>') + '</a:tr>'
    + '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>'
  zip.file(path, original.replace('<p:extLst/>', picture.replace('id="3" name="Photo"', 'id="4" name="Shared Photo"') + table + '<p:extLst/>'))
  const imageContent = await zip.file('ppt/media/example.png').async('uint8array')
  const replacement = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
  const doc = await openPresentation(await zip.generateAsync({ type:'arraybuffer' }))
  try {
    const [, photo, sharedPhoto, register] = (await doc.slide(0)).objects
    assert.equal(register.kind,'table')
    assert.equal(register.editable,true)
    assert.equal(register.table.rows[0].cells.length,1)
    const header = register.table.rows[0].cells[0].paragraphs[0].runs[0]
    const blank = register.table.rows[1].cells[1].paragraphs[0].runs[0]
    const saved = await doc.save({ added:[], objects:{
      [register.id]:{
        box:{ ...register.box, width:6000000, height:2000000 },
        runs:{ [header.id]:'Register map', [blank.id]:'Enabled\nby firmware' },
      },
      [photo.id]:{ picture:{ blob:new Blob([replacement], { type:'image/png' }), url:'unused' } },
    } })
    const savedZip = await JSZip.loadAsync(await saved.arrayBuffer())
    assert.deepEqual(await savedZip.file('ppt/media/example.png').async('uint8array'), imageContent)
    assert.deepEqual(await savedZip.file('ppt/media/editor-picture-1.png').async('nodebuffer'), replacement)
    assert.match(await savedZip.file('[Content_Types].xml').async('string'), /PartName="\/ppt\/media\/editor-picture-1.png" ContentType="image\/png"/)
    const reopened = await openPresentation(await saved.arrayBuffer())
    try {
      const [, changedPhoto, unchangedPhoto, changedTable] = (await reopened.slide(0)).objects
      assert.equal(unchangedPhoto.id,sharedPhoto.id)
      assert.notEqual(changedPhoto.image,unchangedPhoto.image)
      assert.equal(changedPhoto.crop[0],.1)
      assert.equal(changedPhoto.rotation,1)
      assert.equal(changedTable.box.width,6000000)
      assert.deepEqual(changedTable.table.columns,[1800000,4200000])
      assert.equal(changedTable.table.rows[0].cells[0].columns,2)
      assert.equal(changedTable.table.rows[0].cells[0].paragraphs[0].runs[0].text,'Register map')
      assert.equal(changedTable.table.rows[0].cells[0].paragraphs[0].runs[0].style.bold,true)
      const filled = changedTable.table.rows[1].cells[1].paragraphs[0].runs
      assert.deepEqual(filled.map(run => run.text),['Enabled','\n','by firmware'])
      assert.equal(filled[0].style.size,14)
    } finally { reopened.dispose() }
  } finally { doc.dispose() }
})
