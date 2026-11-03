import { createHash } from 'node:crypto'
import { readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

// Hash build inputs, including local configuration, without logging their values.
// Runtime files and Next's own output must not force another build on each launch.
export async function buildFingerprint(root) {
  // A build can contain absolute paths. Moving a checkout must force a fresh build.
  const location = await realpath(root)
  const hash = createHash('sha256').update(process.version + process.platform + process.arch + (process.platform === 'win32' ? location.toLowerCase() : location))
  const roots = new Set(['src', 'public', 'scripts'])
  const rootFiles = /^(package(?:-lock)?\.json|next\.config\.[cm]?[jt]s|tsconfig\.json|postcss\.config\.[cm]?[jt]s|\.env(?:\..+)?)$/
  const visit = async (folder, relative = '') => {
    const entries = (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const key = relative ? relative + '/' + entry.name : entry.name
      if (!relative && !roots.has(entry.name) && !rootFiles.test(entry.name)) continue
      if (key === 'public/scripts/pdfjs' || ['node_modules', '.next', 'output', 'tmp', '.runtime'].includes(entry.name)) continue
      const filename = path.join(folder, entry.name)
      if (entry.isDirectory()) await visit(filename, key)
      else if (entry.isFile()) hash.update(key + '\0').update(await readFile(filename)).update('\0')
    }
  }
  await visit(root)
  // Public environment overrides are compiled into browser bundles too.
  for (const key of Object.keys(process.env).filter(key => key.startsWith('NEXT_PUBLIC_')).sort()) {
    hash.update(key + '\0' + process.env[key] + '\0')
  }
  return hash.digest('hex')
}

export async function reusableBuild(root, fingerprint, buildDirectory = path.join(root, '.next')) {
  try {
    const stamp = JSON.parse(await readFile(path.join(buildDirectory, 'kiosk-build.json'), 'utf8'))
    const buildId = (await readFile(path.join(buildDirectory, 'BUILD_ID'), 'utf8')).trim()
    await readFile(path.join(buildDirectory, 'required-server-files.json'))
    return !!buildId && stamp.buildId === buildId && stamp.fingerprint === fingerprint
  } catch { return false }
}
