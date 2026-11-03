import { spawn } from 'node:child_process'
import { appRoot, readStartupConfig, startupSummary } from './lib/startup-config.mjs'
import { buildFingerprint } from './lib/local-build.mjs'

try {
  process.chdir(appRoot)
  const config = await readStartupConfig()
  if (process.argv.includes('--check')) {
    console.log(JSON.stringify({ ...startupSummary(config), fingerprint: await buildFingerprint(appRoot) }))
  } else {
    const child = spawn(process.execPath, [config.nextExecutable, 'start', '--hostname', config.host, '--port', String(config.port)], {
      cwd: appRoot, env: config.env, stdio: 'inherit', windowsHide: true,
    })
    if (child.pid) console.log('Starting dashboard server (PID ' + child.pid + ').')
    child.on('error', () => { console.error('The app could not start. Check the launcher log.'); process.exitCode = 1 })
    child.on('exit', code => { process.exitCode = code ?? 1 })
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
