import { spawn, spawnSync } from 'node:child_process'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildFingerprint, reusableBuild } from './lib/local-build.mjs'
import { appRoot, readStartupConfig, startupSummary } from './lib/startup-config.mjs'

const root = appRoot
process.chdir(root)

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit', windowsHide: true })
  if (result.error || result.status !== 0) throw new Error('The production build could not finish. Check output/dashboard-server-error.log and output/dashboard-server.log.')
}

try {
  const config = await readStartupConfig(root)
  const fingerprint = await buildFingerprint(root)
  const instance = { ...startupSummary(config), fingerprint, pid: process.pid,
    processStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(), state: 'preparing' }
  await mkdir(path.dirname(config.instancePath), { recursive: true })
  await writeFile(config.instancePath, JSON.stringify(instance))
  if (!await reusableBuild(root, fingerprint, config.buildDirectory)) {
    console.log('Preparing the optimized app. This is only needed after app or configuration changes.')
    const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (await access(npmCli).then(() => true, () => false)) run(process.execPath, [npmCli, 'run', 'build'], config.env)
    else if (process.platform === 'win32') run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm run build'], config.env)
    else run('npm', ['run', 'build'], config.env)
    if (await buildFingerprint(root) !== fingerprint) throw new Error('App files changed during the build. Run the launcher again.')
    const buildId = (await readFile(path.join(config.buildDirectory, 'BUILD_ID'), 'utf8')).trim()
    await writeFile(path.join(config.buildDirectory, 'kiosk-build.json'), JSON.stringify({ fingerprint, buildId }))
  } else console.log('Starting the saved optimized build.')

  // These ignored assets may be absent after restoring or moving a checkout.
  try {
    await Promise.all(['pdf.worker.min.mjs', 'cmaps', 'standard_fonts', 'wasm', 'iccs'].map(file => access(path.join(root, 'public', 'scripts', 'pdfjs', file))))
  } catch { run(process.execPath, ['scripts/sync-editor-assets.mjs'], config.env) }

  instance.state = 'starting'
  await writeFile(config.instancePath, JSON.stringify(instance))
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'start-production.mjs')],
    { cwd: root, env: config.env, stdio: 'inherit', windowsHide: true })
  child.on('error', () => { console.error('The local app could not start.'); process.exitCode = 1 })
  child.on('exit', code => { process.exitCode = code ?? 1 })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
