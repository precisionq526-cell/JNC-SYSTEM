import { access, readFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { isIP } from 'node:net'

export const appRoot = realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'))

export function assertSupportedNode(version = process.version) {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number)
  if (major !== 24 || minor < 18) throw new Error('Install Node.js 24.18 or newer within Node 24, then reopen the launcher. Current version: ' + version)
}

export async function readStartupConfig(root = appRoot) {
  assertSupportedNode()
  const require = createRequire(path.join(root, 'package.json'))
  const nextExecutable = path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next')
  let parse
  try {
    await access(nextExecutable)
    parse = require('dotenv').parse
  } catch { throw new Error('Dependencies are missing or incomplete. Open a terminal in "' + root + '" and run npm ci, then launch again.') }
  let contents
  try { contents = await readFile(path.join(root, '.env.local')) }
  catch { throw new Error('app/.env.local is missing. Copy .env.example to .env.local and configure this PC\'s Supabase settings before launching.') }
  const env = { ...parse(contents), ...process.env }
  for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!env[key]?.trim() || /placeholder|your-project-ref/i.test(env[key])) throw new Error('Configure ' + key + ' in app/.env.local before launching. The example settings cannot connect to the shop database.')
  }
  try {
    if (!['http:', 'https:'].includes(new URL(env.NEXT_PUBLIC_SUPABASE_URL).protocol)) throw new Error()
  } catch { throw new Error('NEXT_PUBLIC_SUPABASE_URL must be a valid http:// or https:// URL in app/.env.local.') }
  const host = env.KIOSK_BIND_HOST?.trim() || '127.0.0.1'
  if (!isIP(host) && !/^[a-z0-9][a-z0-9.-]*$/i.test(host)) throw new Error('KIOSK_BIND_HOST must be an IP address or hostname, such as 127.0.0.1 or 0.0.0.0.')
  const portText = env.KIOSK_PORT?.trim() || '3100'
  const port = Number(portText)
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('KIOSK_PORT must be a whole number from 1 to 65535.')
  const lanIp = env.NEXT_PUBLIC_LAN_IP?.trim()
  if (lanIp && !isIP(lanIp)) throw new Error('NEXT_PUBLIC_LAN_IP must contain the IP only, such as 192.168.1.50, without http:// or a port.')
  const healthHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
  const authority = address => (isIP(address) === 6 ? '[' + address + ']' : address) + ':' + port
  const origin = 'http://' + authority(healthHost)
  const buildDirectory = path.resolve(root, env.KIOSK_BUILD_DIR || '.next')
  if (!buildDirectory.startsWith(path.resolve(root) + path.sep)) throw new Error('KIOSK_BUILD_DIR must be a folder inside app.')
  return {
    root, host, port, env, nextExecutable, buildDirectory,
    healthUrl: origin + '/order', adminUrl: origin + '/login?redirect=/admin',
    lanOrderUrl: lanIp ? 'http://' + authority(lanIp) + '/order' : null,
    instancePath: path.resolve(root, '..', 'output', 'dashboard-instance.json'),
  }
}

// Only public startup details may be sent to PowerShell; never serialize env.
export function startupSummary(config) {
  const { root, host, port, healthUrl, adminUrl, lanOrderUrl, instancePath } = config
  return { root, host, port, healthUrl, adminUrl, lanOrderUrl, instancePath }
}
