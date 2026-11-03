import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { assertSupportedNode } from './lib/startup-config.mjs'
import { buildFingerprint } from './lib/local-build.mjs'

const exec = promisify(execFile)
const realApp = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

async function availablePort() {
  const listener = net.createServer()
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve) })
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  return port
}

async function stopTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') await exec('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }).catch(() => {})
  else { try { process.kill(-pid, 'SIGTERM') } catch {} }
}

async function fixture(t) {
  const container = await fs.mkdtemp(path.join(os.tmpdir(), 'jnc-startup-'))
  const workspace = path.join(container, 'Shop café & spaces')
  const app = path.join(workspace, 'app')
  const elsewhere = path.join(container, 'unrelated folder')
  const port = await availablePort()
  const ownedPids = new Set()
  t.after(async () => {
    for (const pid of ownedPids) await stopTree(pid)
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(container))
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative) && path.basename(container).startsWith('jnc-startup-'))
    await fs.rm(container, { recursive: true, force: true })
  })
  await fs.mkdir(path.join(app, 'scripts', 'lib'), { recursive: true })
  await fs.mkdir(path.join(app, 'node_modules', 'next', 'dist', 'bin'), { recursive: true })
  await fs.mkdir(path.join(workspace, 'scripts'), { recursive: true })
  await fs.mkdir(elsewhere)
  for (const name of ['start-production.mjs', 'local-server.mjs', 'lib/startup-config.mjs', 'lib/local-build.mjs']) {
    await fs.copyFile(path.join(realApp, 'scripts', name), path.join(app, 'scripts', name))
  }
  await fs.cp(path.dirname(path.dirname(require.resolve('dotenv'))), path.join(app, 'node_modules', 'dotenv'), { recursive: true })
  await fs.copyFile(path.join(realApp, '..', 'scripts', 'run-dashboard.ps1'), path.join(workspace, 'scripts', 'run-dashboard.ps1'))
  await fs.copyFile(path.join(realApp, '..', 'Run Dashboard.bat'), path.join(workspace, 'Run Dashboard.bat'))
  await fs.writeFile(path.join(app, 'package.json'), '{"private":true}')
  await fs.writeFile(path.join(app, '.env.local'), [
    'NEXT_PUBLIC_SUPABASE_URL=https://fixture.invalid',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-public-key',
    'SUPABASE_SERVICE_ROLE_KEY=fixture-private-key',
    'KIOSK_BIND_HOST=127.0.0.1', 'KIOSK_PORT=' + port,
  ].join('\n'))
  await fs.writeFile(path.join(app, 'node_modules', 'next', 'dist', 'bin', 'next'), `
const http = require('node:http');
const fs = require('node:fs');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
const host = args[args.indexOf('--hostname') + 1];
fs.writeFileSync(process.env.JNC_STARTUP_TEST_REPORT, JSON.stringify({cwd:process.cwd(),port,host}));
http.createServer((request,response) => {response.setHeader('Content-Type','text/html');response.end('<main class="customer-shell">Startup fixture</main>')}).listen(port,host);
`)
  const env = { ...process.env, JNC_STARTUP_TEST_REPORT: path.join(container, 'observed.json') }
  for (const key of ['KIOSK_PORT', 'KIOSK_BIND_HOST', 'KIOSK_BUILD_DIR', 'NEXT_PUBLIC_LAN_IP', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) delete env[key]
  return { container, workspace: await fs.realpath(workspace), app: await fs.realpath(app), elsewhere, port, env, ownedPids }
}

async function waitReady(port, child) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error('The fixture stopped before becoming ready.')
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/order', { signal: AbortSignal.timeout(500) })
      if (response.status === 200 && (await response.text()).includes('customer-shell')) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('The startup fixture did not become ready.')
}

test('startup rejects Node releases that cannot run this app', () => {
  assert.doesNotThrow(() => assertSupportedNode('v24.18.0'))
  assert.doesNotThrow(() => assertSupportedNode('v24.20.1'))
  for (const version of ['v20.19.0', 'v24.17.0', 'v25.0.0']) assert.throws(() => assertSupportedNode(version), /Node.js 24.18/)
})

test('copying identical source to another folder invalidates its saved build', async t => {
  const { container } = await fixture(t)
  const first = path.join(container, 'first'), second = path.join(container, 'second')
  await fs.mkdir(first); await fs.mkdir(second)
  await fs.writeFile(path.join(first, 'package.json'), '{}'); await fs.writeFile(path.join(second, 'package.json'), '{}')
  assert.notEqual(await buildFingerprint(first), await buildFingerprint(second))
})

test('production starter loads the moved app and its settings from an unrelated terminal folder', async t => {
  const f = await fixture(t)
  const child = spawn(process.execPath, [path.join(f.app, 'scripts', 'start-production.mjs')], { cwd: f.elsewhere, env: f.env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
  f.ownedPids.add(child.pid)
  await waitReady(f.port, child)
  assert.deepEqual(JSON.parse(await fs.readFile(f.env.JNC_STARTUP_TEST_REPORT, 'utf8')), { cwd: f.app, port: f.port, host: '127.0.0.1' })
})

test('startup gives actionable errors for missing configuration and invalid LAN settings', async t => {
  const f = await fixture(t), script = path.join(f.app, 'scripts', 'start-production.mjs')
  await fs.rm(path.join(f.app, '.env.local'))
  await assert.rejects(exec(process.execPath, [script, '--check'], { cwd: f.elsewhere, env: f.env }), error => /\.env.local is missing/.test(error.stderr))
  await fs.writeFile(path.join(f.app, '.env.local'), 'NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co')
  await assert.rejects(exec(process.execPath, [script, '--check'], { cwd: f.elsewhere, env: f.env }), error => /example settings/.test(error.stderr))
  await fs.writeFile(path.join(f.app, '.env.local'), 'NEXT_PUBLIC_SUPABASE_URL=https://fixture.invalid\nNEXT_PUBLIC_SUPABASE_ANON_KEY=public\nSUPABASE_SERVICE_ROLE_KEY=private\nNEXT_PUBLIC_LAN_IP=http://192.168.1.50:3100')
  await assert.rejects(exec(process.execPath, [script, '--check'], { cwd: f.elsewhere, env: f.env }), error => /IP only/.test(error.stderr))
})

test('first launch builds from the new folder and the next launch reuses that build', async t => {
  const f = await fixture(t)
  await fs.writeFile(path.join(f.app, 'package.json'), JSON.stringify({ private: true, scripts: { build: 'node scripts/fixture-build.cjs' } }))
  await fs.writeFile(path.join(f.app, 'scripts', 'fixture-build.cjs'), `
const fs = require('node:fs');
fs.mkdirSync('.next', {recursive:true});
fs.mkdirSync('../output', {recursive:true});
const count = Number(fs.existsSync('../output/build-count') ? fs.readFileSync('../output/build-count','utf8') : 0);
fs.writeFileSync('../output/build-count',String(count+1));
fs.writeFileSync('.next/BUILD_ID','first-fixture-build');
fs.writeFileSync('.next/required-server-files.json','{}');
for (const name of ['pdf.worker.min.mjs','cmaps','standard_fonts','wasm','iccs']) fs.mkdirSync('public/scripts/pdfjs/'+name,{recursive:true});
`)
  for (let launch = 0; launch < 2; launch++) {
    const child = spawn(process.execPath, [path.join(f.app, 'scripts', 'local-server.mjs')], { cwd: f.elsewhere, env: f.env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    f.ownedPids.add(child.pid)
    await waitReady(f.port, child)
    assert.equal(await fs.readFile(path.join(f.workspace, 'output', 'build-count'), 'utf8'), '1')
    await stopTree(child.pid)
    f.ownedPids.delete(child.pid)
  }
})

test('Windows launcher and batch file start a relocated copy, reuse it, and reject stale code', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  await fs.mkdir(path.join(f.app, '.next'))
  await fs.writeFile(path.join(f.app, '.next', 'BUILD_ID'), 'fixture-build')
  await fs.writeFile(path.join(f.app, '.next', 'required-server-files.json'), '{}')
  for (const name of ['pdf.worker.min.mjs', 'cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    await fs.mkdir(path.join(f.app, 'public', 'scripts', 'pdfjs', name), { recursive: true })
  }
  await fs.writeFile(path.join(f.app, '.next', 'kiosk-build.json'), JSON.stringify({ fingerprint: await buildFingerprint(f.app), buildId: 'fixture-build' }))
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(f.workspace, 'scripts', 'run-dashboard.ps1'), '-NoBrowser', '-StartupTimeoutSeconds', '15']
  let first
  try { first = await exec('powershell.exe', args, { cwd: f.elsewhere, env: f.env, windowsHide: true, timeout: 25000 }) }
  catch (error) {
    const logs = await Promise.all(['dashboard-server.log', 'dashboard-server-error.log'].map(name => fs.readFile(path.join(f.workspace, 'output', name), 'utf8').catch(() => '')))
    throw new Error((error.stdout || error.message) + '\n' + logs.join('\n'))
  }
  finally {
    const instance = await fs.readFile(path.join(f.workspace, 'output', 'dashboard-instance.json'), 'utf8').then(JSON.parse).catch(() => null)
    if (instance?.root === f.app) f.ownedPids.add(instance.pid)
  }
  assert.match(first.stdout, /Dashboard is ready/)
  const original = JSON.parse(await fs.readFile(path.join(f.workspace, 'output', 'dashboard-instance.json'), 'utf8'))
  const command = '""' + path.join(f.workspace, 'Run Dashboard.bat') + '" -NoBrowser -StartupTimeoutSeconds 15"'
  const second = await exec(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], { cwd: f.elsewhere, env: f.env, windowsHide: true, windowsVerbatimArguments: true, timeout: 20000 })
  assert.match(second.stdout, /Dashboard is ready/)
  assert.equal(JSON.parse(await fs.readFile(path.join(f.workspace, 'output', 'dashboard-instance.json'), 'utf8')).pid, original.pid)
  await fs.writeFile(path.join(f.app, 'scripts', 'new-source.mjs'), '// changed source')
  await assert.rejects(exec('powershell.exe', args, { cwd: f.elsewhere, env: f.env, windowsHide: true, timeout: 20000 }), error => /Stop the earlier dashboard server/.test(error.stdout))
})
