// Starts only a temporary local copy of the cloud build. No order, mail or print is sent.
import assert from 'node:assert/strict'
import net from 'node:net'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
const exec = promisify(execFile)
const listener = net.createServer()
await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve) })
const port = listener.address().port
await new Promise(resolve => listener.close(resolve))
const base = 'http://127.0.0.1:' + port
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
  cwd: process.cwd(), windowsHide: true, stdio: ['ignore','pipe','pipe'],
  env: { ...process.env, KIOSK_BUILD_DIR: process.env.KIOSK_BUILD_DIR || '.next-cloud-check', KIOSK_DEPLOYMENT: 'cloud', KIOSK_DISABLE_BACKGROUND_WORKERS: '1',
    KIOSK_TICKET_SIGNING_KEY: 'synthetic-smoke-ticket-key-do-not-deploy', KIOSK_UPLOAD_SIGNING_KEY: 'synthetic-smoke-upload-key-do-not-deploy' },
})
let logs = ''
child.stdout.on('data', bytes => { logs = (logs + bytes).slice(-4000) })
child.stderr.on('data', bytes => { logs = (logs + bytes).slice(-4000) })
try {
  let ready = false
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw Error('The cloud smoke server stopped before startup.')
    try { const response = await fetch(base + '/order', { signal: AbortSignal.timeout(1000) }); if (response.ok && (await response.text()).includes('customer-shell')) { ready = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(ready, 'The temporary cloud server must serve the order page.')
  const home = await fetch(base + '/order')
  assert.match(await home.text(), /href="\/privacy"/)
  const privacy = await fetch(base + '/privacy')
  assert.equal(privacy.status, 200)
  const policy = await privacy.text()
  assert.match(policy, /Privacy Policy/)
  assert.match(policy, /Google Drive and Office document conversion/)
  assert.match(policy, /precisionq526@gmail\.com/)
  const admin = await fetch(base + '/admin', { redirect: 'manual' })
  assert.equal(admin.status, 307); assert.equal(new URL(admin.headers.get('location'), base).pathname, '/order')
  assert.equal((await fetch(base + '/api/admin/read')).status, 404)
  assert.equal((await fetch(base + '/api/hardware/heartbeat')).status, 404)
  assert.equal((await fetch(base + '/api/cron/orders')).status, 401)
  const session = await fetch(base + '/api/order/uploads')
  assert.equal(session.status, 200); assert.equal((await session.json()).cloud, true)
  const cookie = session.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly/i)
  const invalid = await fetch(base + '/api/order/uploads', { method: 'POST', headers: { Origin: base, Cookie: cookie.split(';')[0], 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'blocked.exe', type: 'application/octet-stream', size: 12, sha256: 'a'.repeat(64) }) })
  assert.equal(invalid.status, 400)
  assert.match((await invalid.json()).error, /supported file/)
  console.log('Cloud smoke passed: public homepage/privacy links, local-only staff/hardware controls, protected cron, private upload session and unsupported-file rejection.')
} catch (error) {
  // Avoid printing environment values or rendered customer HTML.
  console.error(error.message)
  if (/EPERM|EACCES/.test(logs)) console.error('Windows permissions blocked the temporary server.')
  process.exitCode = 1
} finally {
  if (child.exitCode === null) {
    if (process.platform === 'win32') await exec('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).catch(() => {})
    else child.kill('SIGTERM')
  }
}
