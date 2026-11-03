import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { buildFingerprint, reusableBuild } from './lib/local-build.mjs'

const require = createRequire(import.meta.url)
// Next 16's installed testing entry point still exports the earlier API name.
const { unstable_doesMiddlewareMatch: doesProxyMatch } = require('next/experimental/testing/server')
const { NextRequest } = require('next/server')
const moduleUrl = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const transpile = async file => ts.transpileModule(await readFile(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const proxySource = await transpile('src/proxy.ts')
const { config, proxy } = await import(moduleUrl(proxySource
  .replace("'@/lib/supabase/middleware'", JSON.stringify(moduleUrl('export async function updateSession() {}')))
  .replace("'next/server'", JSON.stringify(pathToFileURL(require.resolve('next/server')).href))
  .replace("'@/lib/server/deployment'", JSON.stringify(moduleUrl(await transpile('src/lib/server/deployment.ts'))))))

test('customer routes and document assets bypass staff auth; every admin route remains protected', () => {
  const matches = url => doesProxyMatch({ config, nextConfig: {}, url })
  for (const url of ['/order', '/order/service/printing', '/order/review', '/order/status', '/scripts/pdfjs/pdf.worker.min.mjs', '/scripts/pdfjs/wasm/openjpeg.wasm', '/_next/static/chunks/app.js']) assert.equal(matches(url), false, url)
  for (const url of ['/admin', '/admin/orders', '/admin/settings', '/admin/orders?x=1', '/login']) assert.equal(matches(url), true, url)
})

test('cloud deployments keep printer controls on the PC while public ordering APIs remain available', async () => {
  const before = process.env.KIOSK_DEPLOYMENT
  process.env.KIOSK_DEPLOYMENT = 'cloud'
  try {
    const admin = await proxy(new NextRequest('https://orders.example.test/admin/orders'))
    assert.equal(new URL(admin.headers.get('location')).pathname, '/order')
    assert.equal((await proxy(new NextRequest('https://orders.example.test/api/admin/print'))).status, 404)
    for (const url of ['/api/order/uploads','/api/order/ticket-email','/api/cron/orders','/api/files/preview']) assert.equal(doesProxyMatch({ config, nextConfig: {}, url }), false)
  } finally { if (before === undefined) delete process.env.KIOSK_DEPLOYMENT; else process.env.KIOSK_DEPLOYMENT = before }
})

const state = { user: null, profile: null, checks: 0 }
globalThis.__jncAuthPerformanceTest = state
const clientMock = moduleUrl(`export function createServerClient() {
  const state = globalThis.__jncAuthPerformanceTest;
  return { auth: { async getUser() { state.checks++; return {data:{user:state.user}} } },
    from() { return { select() { return this }, eq() { return this }, async single() { return {data:state.profile} } } } };
}`)
const configMock = moduleUrl("export const getSupabaseUrl=()=> 'https://test.invalid';export const getSupabaseAnonKey=()=> 'test';")
const middlewareSource = (await transpile('src/lib/supabase/middleware.ts'))
  .replace("'@supabase/ssr'", JSON.stringify(clientMock))
  .replace("'next/server'", JSON.stringify(pathToFileURL(require.resolve('next/server')).href))
  .replace("'./config'", JSON.stringify(configMock))
const { updateSession } = await import(moduleUrl(middlewareSource))
async function removeFixture(root) {
  const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(root))
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative) && path.basename(root).startsWith('jnc-'))
  await rm(root, { recursive: true, force: true })
}

test('anonymous visitors still cannot open admin pages', async () => {
  state.user = null; state.profile = null; state.checks = 0
  const response = await updateSession(new NextRequest('http://localhost:3100/admin/orders'))
  assert.equal(response.status, 307)
  const target = new URL(response.headers.get('location'))
  assert.equal(target.pathname, '/login')
  assert.equal(target.searchParams.get('redirect'), '/admin/orders')
  assert.equal(state.checks, 1)
})

test('authenticated non-admin accounts remain blocked; verified admins can continue', async () => {
  state.user = { id: 'test-user' }; state.profile = { role: 'customer' }
  const blocked = await updateSession(new NextRequest('http://localhost:3100/admin/settings'))
  assert.equal(blocked.status, 307)
  assert.equal(new URL(blocked.headers.get('location')).searchParams.get('error'), 'unauthorized')
  state.profile = { role: 'admin' }
  const allowed = await updateSession(new NextRequest('http://localhost:3100/admin/settings'))
  assert.equal(allowed.status, 200)
  assert.equal(allowed.headers.get('x-middleware-next'), '1')
})

test('saved local builds invalidate after source, asset, dependency or environment changes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jnc-local-build-'))
  try {
    await mkdir(path.join(root, 'src')); await mkdir(path.join(root, 'public'))
    await writeFile(path.join(root, 'package.json'), '{}')
    const before = await buildFingerprint(root)
    for (const filename of ['src/page.tsx', 'public/logo.png', 'package-lock.json', '.env.local']) {
      const destination = path.join(root, filename)
      await writeFile(destination, 'changed build input')
      assert.notEqual(await buildFingerprint(root), before, filename)
      await rm(destination)
      assert.equal(await buildFingerprint(root), before)
    }
    await mkdir(path.join(root, '.next')); await mkdir(path.join(root, 'output'))
    await writeFile(path.join(root, '.next', 'cache.bin'), 'generated')
    await writeFile(path.join(root, 'output', 'server.log'), 'runtime')
    assert.equal(await buildFingerprint(root), before)
  } finally { await removeFixture(root) }
})

test('an incomplete, stale, or replaced production build is never reused', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jnc-build-stamp-'))
  try {
    assert.equal(await reusableBuild(root, 'current'), false)
    await mkdir(path.join(root, '.next'))
    await writeFile(path.join(root, '.next', 'BUILD_ID'), 'production-id')
    await writeFile(path.join(root, '.next', 'kiosk-build.json'), JSON.stringify({ fingerprint: 'current', buildId: 'production-id' }))
    assert.equal(await reusableBuild(root, 'current'), false)
    await writeFile(path.join(root, '.next', 'required-server-files.json'), '{}')
    assert.equal(await reusableBuild(root, 'current'), true)
    assert.equal(await reusableBuild(root, 'changed'), false)
    await writeFile(path.join(root, '.next', 'BUILD_ID'), 'another-build')
    assert.equal(await reusableBuild(root, 'current'), false)
    await writeFile(path.join(root, '.next', 'kiosk-build.json'), '{corrupt')
    assert.equal(await reusableBuild(root, 'current'), false)
  } finally { await removeFixture(root) }
})

const readState = { calls: 0, result: { ok: false, error: 'Unauthorized' }, fail: false }
globalThis.__jncAdminReadTest = readState
const readActions = moduleUrl(`async function run() {
  const state = globalThis.__jncAdminReadTest; state.calls++;
  if (state.fail) throw new Error('Private internal details');
  return state.result;
}
export { run as checkAdminDataHealthAction, run as getAdminNotificationsAction,
  run as getAdminOperationalStatusAction, run as scanAdminPrintersAction,
  run as getAdminAnalyticsAction, run as getAdminDashboardAction, run as getAdminHardwareSnapshotAction,
  run as getAdminHistoryAction, run as getAdminOrdersAction, run as getAdminProfilesAction,
  run as getAdminQueueAction, run as getAdminServiceConfigurationAction, run as getAdminSettingsAction,
  run as getAdminOrderDetailAction, run as getDailyOperationsReportAction, run as getHistoryPageAction,
  run as getPrinterInspectionsAction, run as getRecoverySnapshotAction, run as getWindowsPrintJobsAction,
  run as getSopSettingsAction, run as getWalletSettingsAction };`)
const readRoute = (await transpile('src/app/api/admin/read/route.ts')).replace(/'@\/lib\/actions\/[^']+'/g, JSON.stringify(readActions))
const { GET } = await import(moduleUrl(readRoute))

test('dashboard read responses stay private and unauthorized responses contain no data', async () => {
  readState.result = { ok: false, error: 'Unauthorized' }; readState.fail = false
  for (const kind of ['health', 'notifications', 'operations', 'printers']) {
    const response = await GET(new Request('http://localhost/api/admin/read?kind=' + kind))
    assert.equal(response.status, 401)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.deepEqual(await response.json(), { ok: false, error: 'Unauthorized' })
  }
  const calls = readState.calls
  for (const kind of ['toString', '__proto__', 'delete-order', '']) assert.equal((await GET(new Request('http://localhost/api/admin/read?kind=' + kind))).status, 404)
  assert.equal(readState.calls, calls, 'Unknown reads must never invoke an action')
})

test('dashboard reads preserve successful results and hide internal failures', async () => {
  readState.result = { ok: true, data: { availablePrinters: 2 } }
  const success = await GET(new Request('http://localhost/api/admin/read?kind=operations'))
  assert.equal(success.status, 200)
  assert.deepEqual(await success.json(), readState.result)
  readState.fail = true
  const failure = await GET(new Request('http://localhost/api/admin/read?kind=health'))
  assert.equal(failure.status, 503)
  assert.doesNotMatch(await failure.text(), /Private internal details/)
  readState.fail = false
})

test('slow printer reads can run alongside notifications without serializing the dashboard', async () => {
  const client = await import(moduleUrl(await transpile('src/lib/admin/read-client.ts')))
  const originalFetch = globalThis.fetch, pending = []
  globalThis.fetch = async (url, init) => new Promise(resolve => pending.push({ url, init, resolve }))
  try {
    const printers = client.scanAdminPrintersAction()
    const notifications = client.getAdminNotificationsAction()
    assert.equal(pending.length, 2)
    for (const request of pending) {
      assert.equal(request.init.cache, 'no-store')
      assert.equal(request.init.credentials, 'same-origin')
    }
    pending[1].resolve(Response.json({ ok: true, data: [] }))
    assert.deepEqual(await notifications, { ok: true, data: [] })
    pending[0].resolve(Response.json({ ok: true, data: { printers: [] } }))
    assert.deepEqual(await printers, { ok: true, data: { printers: [] } })
  } finally { globalThis.fetch = originalFetch }
})
