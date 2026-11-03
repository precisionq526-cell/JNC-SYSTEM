import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
const require = createRequire(import.meta.url)
const url = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
export function typescriptLoader(overrides = new Map()) {
  const cache = new Map()
  async function moduleUrl(file) {
    const resolved = path.resolve(file)
    if (overrides.has(resolved)) return overrides.get(resolved)
    if (cache.has(resolved)) return cache.get(resolved)
    let code = ts.transpileModule(await fs.readFile(resolved, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/import ['"]server-only['"];?/g, '')
    for (const match of [...code.matchAll(/(?:from\s*|import\s*\()(['"])([^'"]+)\1/g)]) {
      const spec = match[2]
      if (spec.startsWith('node:')) continue
      let replacement
      if (spec.startsWith('@/') || spec.startsWith('.')) {
        let target = spec.startsWith('@/') ? path.resolve('src', spec.slice(2)) : path.resolve(path.dirname(resolved), spec)
        if (!path.extname(target)) target += '.ts'
        replacement = await moduleUrl(target)
      } else replacement = pathToFileURL(require.resolve(spec)).href
      code = code.replaceAll(match[1] + spec + match[1], JSON.stringify(replacement))
    }
    const result = url(code); cache.set(resolved, result); return result
  }
  return async file => import(await moduleUrl(file))
}
