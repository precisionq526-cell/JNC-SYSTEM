import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { parseEnv } from 'node:util'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workspace = path.dirname(root)
const name = process.argv[2] || 'JNC-Windows-Ready-2026-11-03-Order-Cards'
if (!/^[a-zA-Z0-9-]+$/.test(name)) throw new Error('Use a plain package directory name.')
const target = path.join(workspace, 'output', name, 'JNC-System')
await fs.mkdir(target, { recursive: false }).catch(async error => {
  if (error.code !== 'ENOENT') throw error
  await fs.mkdir(path.dirname(target), { recursive: true }); await fs.mkdir(target)
})
const buildDirectory = '.next-windows-release'
const standalone = path.join(root, buildDirectory, 'standalone')
await fs.access(path.join(standalone, 'server.js'))
await fs.cp(standalone, path.join(target, 'app'), { recursive: true, dereference: true, filter: source => !/^\.env(?:\.|$)/.test(path.basename(source)) })
await fs.cp(path.join(root, buildDirectory, 'static'), path.join(target, 'app', buildDirectory, 'static'), { recursive: true, dereference: true })
await fs.cp(path.join(root, 'public'), path.join(target, 'app', 'public'), { recursive: true, dereference: true })
const setupScripts = new Set(['portable-server.mjs', 'prepare-cloud-ordering.mjs', 'authorize-google-conversion.mjs', 'lib/cloud-email-migration.mjs'])
for (const folder of ['scripts', 'vendor', 'supabase']) await fs.cp(path.join(root, folder), path.join(target, 'app', folder), { recursive: true, dereference: true,
  filter: source => path.basename(source).toLowerCase() !== 'sumatrapdf-settings.txt' && (folder !== 'scripts' || !path.extname(source) || source.endsWith('.ps1') || setupScripts.has(path.relative(path.join(root, 'scripts'), source).replaceAll('\\', '/'))) })
await fs.cp(path.join(root, 'node_modules', 'dotenv'), path.join(target, 'app', 'node_modules', 'dotenv'), { recursive: true, dereference: true })
await fs.copyFile(path.join(root, '.env.example'), path.join(target, 'app', '.env.example'))
await fs.copyFile(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(target, 'app', 'THIRD_PARTY_NOTICES.md'))
await fs.mkdir(path.join(target, 'runtime'))
await fs.copyFile(process.execPath, path.join(target, 'runtime', 'node.exe'))
await fs.copyFile(path.join(workspace, 'output', 'node-runtime-LICENSE.txt'), path.join(target, 'runtime', 'LICENSE.txt'))
await fs.mkdir(path.join(target, 'scripts'))
for (const file of ['run-portable-dashboard.ps1','setup-dashboard.ps1','stop-dashboard.ps1','allow-local-network.ps1']) await fs.copyFile(path.join(workspace,'scripts',file),path.join(target,'scripts',file))
for (const file of ['Run Dashboard.bat','Setup Dashboard.bat','Stop Dashboard.bat','Fix Printer Setup.bat','Allow Local Network.bat']) await fs.copyFile(path.join(workspace,file),path.join(target,file))
const settings = parseEnv(await fs.readFile(path.join(root, '.env.local'), 'utf8'))
const buildId = (await fs.readFile(path.join(root, buildDirectory, 'BUILD_ID'), 'utf8')).trim()
const publicConfigFingerprint = createHash('sha256').update(settings.NEXT_PUBLIC_SUPABASE_URL + '\n' + settings.NEXT_PUBLIC_SUPABASE_ANON_KEY).digest('hex')
await fs.writeFile(path.join(target, 'app', 'portable-release.json'), JSON.stringify({ buildId, buildDirectory, publicConfigFingerprint, platform: process.platform, arch: process.arch, nodeVersion: process.version, createdAt: new Date().toISOString() }, null, 2))
const updateFiles = ['20261027170000_multi_printer_dispatch.sql','20261028090000_staff_print_completion.sql','20261029090000_printer_queue_readiness.sql','20261029110000_staff_selected_print_dispatch.sql','20261029130000_printing_lane_output_confirmation.sql','20261103090000_cloud_ordering.sql','20261108090000_order_lifecycle_alignment.sql','20261129090000_qms_formulas.sql']
await fs.writeFile(path.join(target, 'UPDATE DATABASE.sql'), (await Promise.all(updateFiles.map(file => fs.readFile(path.join(root,'supabase','migrations',file),'utf8')))).join('\n\n'))
await fs.copyFile(path.join(workspace, 'docs', 'WINDOWS-READY-SETUP.md'), path.join(target, 'START HERE.md'))
await fs.copyFile(path.join(workspace, 'docs', 'ORDER-FLOW-REVIEW-2026-10-30.md'), path.join(target, 'ORDER FLOW.md'))
await fs.copyFile(path.join(workspace, 'docs', 'VERCEL-ORDERING.md'), path.join(target, 'CLOUD ORDERING.md'))

async function* walk(folder) {
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name)
    if (entry.isSymbolicLink()) throw new Error('The package must not contain machine-specific symbolic links: ' + file)
    if (entry.isDirectory()) yield* walk(file)
    else if (entry.isFile()) yield file
  }
}
// Retain license notices for production packages even if file tracing omitted them.
for await (const file of walk(path.join(target,'app','node_modules'))) {
  if (path.basename(file) !== 'package.json') continue
  const relative = path.relative(path.join(target,'app'),path.dirname(file)), source = path.join(root,relative)
  for (const notice of ['LICENSE','LICENSE.txt','LICENSE.md','LICENCE','COPYING','NOTICE']) {
    await fs.copyFile(path.join(source,notice),path.join(path.dirname(file),notice)).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}
const sensitiveValues = Object.entries(settings).filter(([key,value]) => !key.startsWith('NEXT_PUBLIC_') && /SECRET|PASSWORD|PASS$|SERVICE_ROLE|PRIVATE_KEY|SIGNING_KEY|TOKEN/.test(key) && value.length >= 8).map(([,value]) => Buffer.from(value))
const manifest = []
for await (const file of walk(target)) {
  const relative = path.relative(target,file).replaceAll('\\','/')
  if (/^\.env(?:\.|$)/.test(path.basename(file)) && path.basename(file) !== '.env.example') throw new Error('Private environment file found in package.')
  if (path.basename(file).toLowerCase() === 'sumatrapdf-settings.txt' || /\.(?:sqlite(?:-\w+)?|db(?:-\w+)?|log|pfx|p12|pem|key)$/i.test(relative) || /(^|\/)(\.runtime|KioskFiles|print-receipts|payment-proofs|student-proofs)(\/|$)/i.test(relative)) throw new Error('Private runtime data found in package: ' + relative)
  const bytes = await fs.readFile(file)
  if (sensitiveValues.some(secret => bytes.includes(secret))) throw new Error('A private configuration value was found in a packaged file: ' + relative)
  manifest.push({ path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
}
await fs.writeFile(path.join(target,'RELEASE-MANIFEST.json'),JSON.stringify({buildId,files:manifest},null,2))
console.log(JSON.stringify({target,buildId,files:manifest.length,bytes:manifest.reduce((sum,file)=>sum+file.bytes,0),privateConfigurationIncluded:false}))
