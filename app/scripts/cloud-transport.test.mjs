import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID, createHash, createHmac } from 'node:crypto'
import JSZip from 'jszip'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { typescriptLoader } from './lib/load-typescript.mjs'
import { syncPreparedPdf } from './lib/file-sync.mjs'

const savedEnv = { ...process.env }, realFetch = globalThis.fetch
process.env.KIOSK_DEPLOYMENT = 'cloud'
process.env.KIOSK_TICKET_SIGNING_KEY = 'synthetic-ticket-key-for-cloud-tests-only'
process.env.KIOSK_UPLOAD_SIGNING_KEY = 'synthetic-upload-key-for-cloud-tests-only'
after(() => { globalThis.fetch = realFetch; for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]; Object.assign(process.env, savedEnv) })
const url = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const objects = new Map(), quotes = new Map()
let cookie = ''
globalThis.__cloudTransportCookie = () => cookie
globalThis.__cloudTransportStorage = {
  storage: { from(bucket) { return {
    async upload(name, bytes) { const key = bucket + '/' + name; if (objects.has(key)) return { error: { message: 'Already exists' } }; objects.set(key, Buffer.from(bytes)); return { error: null } },
    async download(name) { const bytes = objects.get(bucket + '/' + name); return bytes ? { data: new Blob([bytes]), error: null } : { data: null, error: { message: 'Not found' } } },
    async info(name) { const bytes = objects.get(bucket + '/' + name); return bytes ? { data: { size: bytes.length }, error: null } : { data: null, error: { message: 'Not found' } } },
    async createSignedUrl(name) { return { data: { signedUrl: 'https://storage.example.test/' + bucket + '/' + name + '?private-test-token' }, error: null } },
  } } },
  from(table) { let id; return {
    select() { return this }, eq(_field, value) { id = value; return this },
    async upsert(row) { assert.equal(table, 'cloud_order_quotes'); quotes.set(row.id, row); return { error: null } },
    async maybeSingle() { return { data: quotes.get(id) ?? null, error: null } },
  } },
}
const load = typescriptLoader(new Map([
  [path.resolve('src/lib/supabase/admin.ts'), url('export const supabaseAdmin=globalThis.__cloudTransportStorage')],
  [path.resolve('node_modules/next/headers.js'), url('export const cookies=async()=>({get:()=>({value:globalThis.__cloudTransportCookie()})})')],
]))
// next/headers is a package import, so provide its entry through a small source override.
const cloudSource = await fs.readFile('src/lib/server/cloud-files.ts', 'utf8')
const ts = await import('typescript')
let cloudCode = ts.transpileModule(cloudSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/import ['"]server-only['"];?/g, '')
const proof = await load('src/lib/server/upload-proof.ts')
const deploy = await load('src/lib/server/deployment.ts')
const proofUrl = url('export const DERIVED_BUCKET="order-derived",UPLOAD_BUCKET="order-staging",MAX_ORDER_BYTES=209715200;export const readSession=globalThis.__cloudProof.readSession,verifyUpload=globalThis.__cloudProof.verifyUpload')
globalThis.__cloudProof = proof
cloudCode = cloudCode.replace("'next/headers'", JSON.stringify(url('export const cookies=async()=>({get:()=>({value:globalThis.__cloudTransportCookie()})})')))
  .replace("'@/lib/supabase/admin'", JSON.stringify(url('export const supabaseAdmin=globalThis.__cloudTransportStorage')))
  .replace("'./deployment'", JSON.stringify(url('export const isCloudDeployment=()=>process.env.KIOSK_DEPLOYMENT==="cloud"')))
  .replace("'./upload-proof'", JSON.stringify(proofUrl))
const transport = await import(url(cloudCode))
const session = randomUUID()
cookie = proof.signSession(session)
const bytes = Buffer.from('%PDF-1.7\nSynthetic private document')
function reference(data = bytes) {
  const ref = proof.signUpload({ path: session + '/' + randomUUID(), name: 'source.pdf', type: 'application/pdf', size: data.length,
    sha256: createHash('sha256').update(data).digest('hex'), session, expires: Date.now() + 3600000 })
  objects.set('order-staging/' + ref.path, data)
  return ref
}
function manifest(refs) { const form = new FormData(); form.set('options', '{"Copies":1}'); form.set('__uploads', JSON.stringify(refs.map(ref => ({ field: 'files', ref })))); return form }

test('signed private uploads reject another browser, changed metadata, traversal and expired capabilities', () => {
  const ref = reference()
  assert.equal(proof.verifyUpload(ref, session).path, ref.path)
  assert.throws(() => proof.verifyUpload(ref, randomUUID()))
  for (const patch of [{ name: 'changed.pdf' }, { size: ref.size + 1 }, { path: session + '/../private' }, { expires: Date.now() - 1 }, { signature: 'x' }]) assert.throws(() => proof.verifyUpload({ ...ref, ...patch }, session))
  assert.equal(proof.readSession(cookie), session)
  assert.equal(proof.readSession(cookie + 'x'), null)
})
test('same-origin checks use the public Host behind a proxy and reject cross-site or malformed origins', () => {
  assert.equal(transport.isSameOrigin(new Request('http://internal:3100/api/order/uploads', { headers: { Host: 'orders.example.test', Origin: 'https://orders.example.test' } })), true)
  for (const origin of ['https://other.example.test','null','file://orders.example.test']) assert.equal(transport.isSameOrigin(new Request('http://internal:3100/api/order/uploads', { headers: { Host: 'orders.example.test', Origin: origin } })), false)
})
test('large file manifests restore byte-identical files without accepting client paths or checksums on trust', async () => {
  const large = Buffer.alloc(5 * 1024 * 1024, 37), ref = reference(large)
  const restored = await transport.resolveUploadForm(manifest([ref]))
  assert.equal(restored.get('options'), '{"Copies":1}')
  assert.deepEqual(Buffer.from(await restored.get('files').arrayBuffer()), large)
  objects.set('order-staging/' + ref.path, Buffer.alloc(large.length, 38))
  await assert.rejects(transport.resolveUploadForm(manifest([ref])), /do not match/)
  objects.delete('order-staging/' + ref.path)
  await assert.rejects(transport.resolveUploadForm(manifest([ref])), /incomplete/)
})
test('mixed attachments, a different upload session, and oversized aggregate manifests are rejected', async () => {
  const ref = reference(), form = manifest([ref]); form.append('files', new File([bytes], 'extra.pdf'))
  await assert.rejects(transport.resolveUploadForm(form), /mix/)
  cookie = proof.signSession(randomUUID())
  await assert.rejects(transport.resolveUploadForm(manifest([ref])), /another browser/)
  cookie = proof.signSession(session)
  const huge = proof.signUpload({ ...ref, size: 150 * 1024 * 1024 })
  await assert.rejects(transport.resolveUploadForm(manifest([huge, huge])), /200 MB/)
})
test('large preview and editor responses use private download URLs; local responses keep their bytes', async () => {
  const response = await transport.fileResponse(bytes, 'application/pdf')
  assert.equal(response.headers.get('X-Kiosk-Download'), '1')
  const result = await response.json()
  assert.match(result.downloadUrl, /^https:\/\/storage\.example\.test\/order-derived\/responses\//)
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  process.env.KIOSK_DEPLOYMENT = 'local'
  assert.equal(deploy.isCloudDeployment(), false)
  const local = await transport.fileResponse(bytes, 'application/pdf')
  assert.deepEqual(Buffer.from(await local.arrayBuffer()), bytes)
  process.env.KIOSK_DEPLOYMENT = 'cloud'
})
test('shared quotes survive a new module instance and retain server-owned pricing payloads', async () => {
  const store = await load('src/lib/server/order-store.ts'), id = randomUUID(), payload = { quote: { total: 35, student: false }, hashes: [{ hash: 'original' }] }
  await store.savePrintQuote(id, payload, new Date(Date.now() + 60000).toISOString())
  const other = await typescriptLoader(new Map([[path.resolve('src/lib/supabase/admin.ts'), url('export const supabaseAdmin=globalThis.__cloudTransportStorage')]]))('src/lib/server/order-store.ts')
  assert.deepEqual(JSON.parse((await other.readPrintQuote(id)).payload), payload)
  assert.equal(await other.readPrintQuote(randomUUID()), null)
})
test('Google conversion caches by edited source bytes, retains the source, and deletes temporary copies', async () => {
  process.env.GOOGLE_CONVERSION_CLIENT_ID = 'synthetic-client'
  process.env.GOOGLE_CONVERSION_CLIENT_SECRET = 'synthetic-secret'
  process.env.GOOGLE_CONVERSION_REFRESH_TOKEN = 'synthetic-refresh'
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const address = String(input); calls.push([address, init.method])
    if (address === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'synthetic-access', expires_in: 3600 })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    if (address.includes('/upload/drive/v3/files?uploadType=resumable')) return new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=synthetic' } })
    if (init.method === 'PUT') return Response.json({ id: 'synthetic-document' })
    if (address.includes('/export?')) return new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } })
    throw Error('Unexpected synthetic API call')
  }
  const zip = new JSZip(); zip.file('word/document.xml', '<document>Original text</document>')
  const original = await zip.generateAsync({ type: 'uint8array' }), file = new File([original], 'editable.docx')
  const google = await load('src/lib/server/google-conversion.ts')
  assert.deepEqual(await google.googleOfficePdf(file), bytes)
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), original)
  const count = calls.length
  assert.deepEqual(await google.googleOfficePdf(file), bytes)
  assert.equal(calls.length, count)
  zip.file('word/document.xml', '<document>Edited text</document>')
  await google.googleOfficePdf(new File([await zip.generateAsync({ type: 'uint8array' })], 'editable.docx'))
  assert.equal(calls.filter(([, method]) => method === 'DELETE').length, 2)
  assert.equal(calls.filter(([address]) => address.endsWith('/token')).length, 1)
})
test('Google rejects unsafe Office packages and never returns a fake PDF', async () => {
  const zip = new JSZip(); zip.file('word/embeddings/program.bin', 'embedded')
  const google = await load('src/lib/server/google-conversion.ts')
  await assert.rejects(google.googleOfficePdf(new File([await zip.generateAsync({ type: 'uint8array' })], 'unsafe.docx')), /Embedded/)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => String(input).includes('/export?') ? new Response('not a PDF') : originalFetch(input, init)
  const safe = new JSZip(); safe.file('word/document.xml', '<document>New conversion</document>')
  await assert.rejects(google.googleOfficePdf(new File([await safe.generateAsync({ type: 'uint8array' })], 'broken.docx')), /valid PDF/)
})
test('the shop retains the exact quoted PDF for offline printing and rejects changed source/layout/derived bytes', async () => {
  const prepared = await load('src/lib/printing/prepared-pdf.ts'), sourceHash = createHash('sha256').update(bytes).digest('hex'), options = { 'Paper Size': 'A4' }
  const ref = await prepared.savePreparedPdf(randomUUID(), 0, bytes, sourceHash, options)
  assert.deepEqual(await prepared.readPreparedPdf(ref, bytes, options), bytes)
  await assert.rejects(prepared.readPreparedPdf(ref, Buffer.from('changed'), options), /does not match/)
  await assert.rejects(prepared.readPreparedPdf(ref, bytes, { 'Paper Size': 'Legal' }), /does not match/)
  const root = await fs.mkdtemp(path.resolve('../tmp/cloud-pdf-'))
  await syncPreparedPdf(globalThis.__cloudTransportStorage, root, { metadata: { sha256: sourceHash, preparedPdf: ref } })
  objects.delete(ref.bucket + '/' + ref.path)
  process.env.KIOSK_DEPLOYMENT = 'local'; process.env.KIOSK_LOCAL_PATH = root
  assert.deepEqual(await prepared.readPreparedPdf(ref, bytes, options), bytes)
  process.env.KIOSK_DEPLOYMENT = 'cloud'
  objects.set(ref.bucket + '/' + ref.path, Buffer.from('damaged'))
  await assert.rejects(prepared.readPreparedPdf(ref, bytes, options), /verification/)
})
test('PDF text editing and bold formatting work without the Windows font directory', async () => {
  const prior = process.env.WINDIR
  process.env.WINDIR = path.resolve('../tmp/absent-cloud-font-directory')
  try {
    const editor = await load('src/lib/editor/pdf-layout-server.ts'), pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica)
    pdf.addPage([595,842]).drawText('Printable message', { x: 50, y: 700, size: 12, font })
    const source = await pdf.save(), layout = editor.inspectPdfLayout(source)
    const span = layout.pages[0].spans.find(item => item.text.includes('Printable'))
    const edited = await editor.savePdfLayoutEdits(source, [{ id: span.id, text: 'Edited message', bold: true }])
    const result = editor.inspectPdfLayout(edited)
    assert.equal(result.pages.length, 1)
    assert.ok(result.pages[0].spans.some(item => item.text.includes('Edited message') && item.bold))
    assert.ok(editor.inspectPdfLayout(source).pages[0].spans.some(item => item.text.includes('Printable message')))
  } finally { if (prior === undefined) delete process.env.WINDIR; else process.env.WINDIR = prior }
})
test('shared mode retains local shop quotes and verified wallets during outages while cloud requests fail closed', async () => {
  const shared = process.env.KIOSK_SHARED_ORDERS
  process.env.KIOSK_SHARED_ORDERS = '1'; process.env.KIOSK_DEPLOYMENT = 'local'
  const localQuotes = new Map(), localValues = new Map([['wallet-settings-v1', { accounts: [{ method: 'gcash', enabled: true, name: 'Verified synthetic account', number: '09123456789' }], updatedAt: null }]])
  globalThis.__offlineCloudState = {
    localDatabase: () => ({ prepare: () => ({ run: (id, payload, expires_at) => localQuotes.set(id, { payload, expires_at }), get: id => localQuotes.get(id) }) }),
    cacheValue: (key, value) => localValues.set(key, value), cachedValue: key => localValues.has(key) ? { value: localValues.get(key) } : null,
  }
  const offline = typescriptLoader(new Map([
    [path.resolve('src/lib/sop/local-store.ts'), url('export const {localDatabase,cacheValue,cachedValue}=globalThis.__offlineCloudState')],
    [path.resolve('src/lib/supabase/admin.ts'), url('export const supabaseAdmin={from:()=>({upsert:async()=>({error:{message:"Offline"}}),select(){return this},eq(){return this},maybeSingle:async()=>({data:null,error:{message:"Offline"}})})}')],
  ]))
  try {
    const store = await offline('src/lib/server/order-store.ts'), wallets = await offline('src/lib/server/wallet-settings.ts'), id = randomUUID(), payload = { quote: { total: 9 } }
    await store.savePrintQuote(id, payload, new Date(Date.now() + 60000).toISOString())
    assert.deepEqual(JSON.parse((await store.readPrintQuote(id)).payload), payload)
    assert.equal((await wallets.onlineWalletAccounts())[0].name, 'Verified synthetic account')
    process.env.KIOSK_DEPLOYMENT = 'cloud'
    await assert.rejects(store.savePrintQuote(randomUUID(), payload, new Date().toISOString()), /could not be saved/)
    await assert.rejects(wallets.onlineWalletAccounts(), /could not be loaded/)
  } finally { process.env.KIOSK_DEPLOYMENT = 'cloud'; if (shared === undefined) delete process.env.KIOSK_SHARED_ORDERS; else process.env.KIOSK_SHARED_ORDERS = shared }
})
test('shared ticket signatures work across cloud and shop while older shop QR tickets remain valid', async () => {
  const legacy = 'synthetic-original-shop-signing-key'
  const tickets = await typescriptLoader(new Map([[path.resolve('src/lib/sop/local-store.ts'), url('export const localSecret=()=>"synthetic-original-shop-signing-key"')]]))('src/lib/sop/pickup-token.ts')
  const id = randomUUID(), online = tickets.pickupToken(id)
  process.env.KIOSK_DEPLOYMENT = 'local'
  assert.equal(tickets.readPickupToken('JNC:' + online), id)
  const older = id + '.' + createHmac('sha256', legacy).update('pickup-v1:' + id).digest('base64url')
  assert.equal(tickets.readPickupToken(older), id)
  process.env.KIOSK_DEPLOYMENT = 'cloud'
  const key = process.env.KIOSK_TICKET_SIGNING_KEY
  delete process.env.KIOSK_TICKET_SIGNING_KEY
  try { assert.throws(() => tickets.pickupToken(id), /shared shop signing key/) } finally { process.env.KIOSK_TICKET_SIGNING_KEY = key }
})
