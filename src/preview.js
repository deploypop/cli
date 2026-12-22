import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

const generated = new Set(['node_modules', 'dist', 'build', 'coverage', 'out', 'vendor', '__pycache__'])
const database = /\.(?:db|sqlite[23]?)(?:-wal|-shm|-journal)?$/i
const excluded = /(?:^id_(?:rsa|ed25519)|credential|secret|^service[-_]?account|^auth\.json$|\.(?:env|pem|crt|key|pfx|p12|kdbx|sql|dump|bak|log|zip|tar|gz)$)/i

function classify(files, root) {
  if (files.some(name => /^(?:Dockerfile|(?:docker-)?compose\.ya?ml|requirements\.txt|pyproject\.toml|go\.mod|pom\.xml)$/i.test(name)))
    throw Error('Mixed or unsupported runtime. Choose a single static, Vite or Node.js folder.')
  if (files.includes('package.json')) {
    const manifest = join(root, 'package.json')
    if (lstatSync(manifest).size > 1024 * 1024) throw Error('package.json is too large to inspect.')
    let pkg
    try { pkg = JSON.parse(readFileSync(manifest, 'utf8')) }
    catch { throw Error('Cannot parse package.json.') }
    if (pkg?.workspaces) throw Error('Select one app inside this workspace.')
    const vite = !!(pkg?.devDependencies?.vite || pkg?.dependencies?.vite)
    const start = typeof pkg?.scripts?.start === 'string' && pkg.scripts.start.trim()
    if (vite && start) throw Error('Both Vite and a start script were found. Clarify the runtime first.')
    if (vite && files.includes('index.html') && typeof pkg.scripts?.build === 'string' && /\bvite\s+build\b/.test(pkg.scripts.build))
      return 'vite'
    if (!vite && start) return 'node'
    throw Error('Expected a Vite build with index.html or a Node.js start script.')
  }
  if (files.includes('index.html')) return 'static'
  throw Error('No supported entry point. Choose a project folder with index.html or package.json.')
}

// This is a local inventory only. It never runs project code or creates an archive.
export function preview(dir) {
  const root = realpathSync(dir)
  if (!lstatSync(root).isDirectory()) throw Error('Choose a directory.')
  const files = [], warnings = new Set()
  let skipped = 0, bytes = 0, visited = 0
  function walk(prefix, depth) {
    if (depth > 32) throw Error('Folder nesting exceeds the preview limit.')
    for (const item of readdirSync(join(root, prefix), { withFileTypes: true })) {
      if (++visited > 20000) throw Error('Too many entries. Select a smaller app directory.')
      const name = item.name
      const path = prefix + name
      if (item.isSymbolicLink() && /^(?:package\.json|index\.html|Dockerfile)$/i.test(name))
        throw Error('Project entry points must be regular files.')
      if (database.test(name) || /^(?:uploads|storage)$/i.test(name))
        warnings.add('Possible local data. Decide how to persist it before deployment.')
      if (item.isSymbolicLink() || name.startsWith('.') || generated.has(name) ||
          database.test(name) || excluded.test(name) || /^(?:uploads|storage)$/i.test(name) ||
          /[\x00-\x1f\x7f\\]/.test(name)) { skipped++; continue }
      if (item.isDirectory()) { walk(path + '/', depth + 1); continue }
      if (!item.isFile()) { skipped++; continue }
      if (prefix && name === 'package.json') throw Error('Nested package.json found. Select a single project directory.')
      bytes += lstatSync(join(root, path)).size
      files.push(path)
    }
  }
  walk('', 0)
  const runtime = classify(files, root)
  return { root, runtime, files: files.sort(), bytes, skipped, warnings: [...warnings] }
}
