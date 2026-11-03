import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
try {
  const release = JSON.parse(await fs.readFile(path.join(appRoot, 'portable-release.json'), 'utf8'))
  if (process.platform !== release.platform || process.arch !== release.arch) throw new Error('Use this package on Windows 10/11 64-bit. It includes its own Windows runtime.')
  const settingsFile = path.join(appRoot, '.env.local')
  let settings
  try { settings = await fs.readFile(settingsFile, 'utf8') } catch { throw new Error('Shop settings are missing. Run Setup Dashboard.bat and select the .env.local file from the working installation.') }
  const env = { ...process.env, ...parseEnv(settings) }
  for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!env[key]?.trim() || /placeholder|your-project-ref/i.test(env[key])) throw new Error('The shop settings are incomplete: ' + key + '. Import the settings from the working shop installation using Setup Dashboard.bat.')
  }
  const publicFingerprint = createHash('sha256').update(env.NEXT_PUBLIC_SUPABASE_URL + '\n' + env.NEXT_PUBLIC_SUPABASE_ANON_KEY).digest('hex')
  if (release.publicConfigFingerprint !== publicFingerprint) throw new Error('These settings belong to a different shop database. Import this shop\'s settings; a different database needs its own release build.')
  const buildId = (await fs.readFile(path.join(appRoot, release.buildDirectory, 'BUILD_ID'), 'utf8')).trim()
  if (buildId !== release.buildId) throw new Error('The release is incomplete. Extract the entire ZIP again to a new folder.')
  const host = env.KIOSK_BIND_HOST?.trim() || '127.0.0.1', port = Number(env.KIOSK_PORT || 3100)
  if (!isIP(host) && host !== 'localhost') throw new Error('Use Setup Dashboard.bat to set a valid local or network address.')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('KIOSK_PORT in app/.env.local must be from 1 to 65535.')
  const healthHost = ['0.0.0.0','::'].includes(host) ? '127.0.0.1' : host
  const origin = 'http://' + (isIP(healthHost) === 6 ? '[' + healthHost + ']' : healthHost) + ':' + port
  const fingerprint = createHash('sha256').update(buildId + '\n' + appRoot + '\n' + settings).digest('hex')
  const summary = { root: appRoot, host, port, healthUrl: origin + '/order', adminUrl: origin + '/login?redirect=/admin', fingerprint,
    instancePath: path.resolve(appRoot, '../output/dashboard-instance.json') }
  if (process.argv.includes('--check')) { console.log(JSON.stringify(summary)) }
  else {
    const dataRoot = env.KIOSK_LOCAL_PATH || path.join(env.LOCALAPPDATA || path.resolve(appRoot, '..'), 'JNC-System', 'files')
    env.KIOSK_LOCAL_PATH = dataRoot
    env.KIOSK_RUNTIME_PATH ||= path.join(dataRoot, '.runtime')
    env.HOSTNAME = host; env.PORT = String(port); env.KIOSK_PORT = String(port)
    env.NODE_ENV = 'production'; env.NEXT_TELEMETRY_DISABLED = '1'
    Object.assign(process.env, env)
    await fs.mkdir(env.KIOSK_RUNTIME_PATH, { recursive: true })
    await fs.mkdir(path.dirname(summary.instancePath), { recursive: true })
    await fs.writeFile(summary.instancePath, JSON.stringify({ ...summary, pid: process.pid, processStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(), state: 'starting' }))
    process.chdir(appRoot)
    await import(pathToFileURL(path.join(appRoot, 'server.js')).href)
  }
} catch (error) { console.error(error.message); process.exitCode = 1 }
