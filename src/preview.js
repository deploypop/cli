import { scanSite, issueText, repairText } from './health/diagnostics.mjs'
import { openSync, closeSync, fstatSync, readSync, lstatSync, readdirSync, realpathSync, constants } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { dataInspector, localData, databasePlan } from './data.js'
import ignore from 'ignore'
import { zipSync } from 'fflate'

export class PreviewError extends Error {}

const generated = new Set(['node_modules', 'dist', 'build', 'coverage', 'out', 'vendor', '__pycache__', 'target'])
export const excluded = /(?:^id_(?:rsa|ed25519|ecdsa|dsa)|credentials?|secrets?\.(?:json|ya?ml|txt|toml|ini)|^service[-_]?account|^(?:auth\.json|kubeconfig|netrc|passwords?\.txt|keystore|token\.json)$|(?:^|\.)env(?:\.|$)|\.(?:pem|crt|key|ppk|der|p8|pfx|p12|kdbx|jks|sql|dump|bak|log|zip|tar|gz|tgz|7z|rar)$)/i
export const risks = [
  ['私钥', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['访问令牌', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[\w]{30,}|sk-(?:proj-)?[A-Za-z0-9_-]{24,}|xox[baprs]-[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AKID[A-Za-z0-9]{30,}|[a-f0-9-]{36}\.[a-f0-9]{64})\b/],
  ['连接凭据', /\b(?:https?|postgres(?:ql)?|mysql2?|mariadb|mongodb|redis)(?:\+[\w-]+)?:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ['硬编码凭据', /(?:password|passwd|api[_-]?key|client[_-]?secret|access[_-]?token|secret[_-]?key|\bsecret|\btoken)["']?\s*[:=]\s*["'][^"'$\s]{8,}["']/i],
  ['明文令牌', /(?:^|\n)[ \t]*(?:export[ \t]+)?[\w-]*(?:token|password|secret|api[_-]?key)\s*=\s*["']?[A-Za-z0-9+_./=-]{8,}/i],
  ['授权头', /\bBearer\s+[A-Za-z0-9._~-]{24,}/i]
]
const sourceRisks = [
  ...risks,
  ['数据库连接信息', /\b(?:postgres(?:ql)?|mysql2?|mariadb|mongodb|redis)(?:\+[\w-]+)?:\/\/[^\s/"'`$<>]+/i],
  ['数据库口令', /(?:^|[\s{,])["']?(?:password|passwd|(?:DB|DATABASE|MYSQL|POSTGRES|PG)_?(?:PASS|PASSWORD))["']?\s*[:=]\s*["'`][^"'`$\r\n]+["'`]/i],
]
const maxBytes = 150 * 1024 * 1024
const sha = data => createHash('sha256').update(data).digest('hex')

function manifest(data) {
  if (!data) return {}
  try { return JSON.parse(data.toString('utf8')) }
  catch { throw new PreviewError('Cannot parse package.json.') }
}

function classify(files, pkg, selected) {
  const vite = !!(pkg?.devDependencies?.vite || pkg?.dependencies?.vite)
  const start = typeof pkg?.scripts?.start === 'string' && pkg.scripts.start.trim()
  const build = typeof pkg?.scripts?.build === 'string' && pkg.scripts.build.trim()
  const html = files.includes('index.html')
  if (selected) {
    if ((selected === 'static' && html) || (selected === 'node' && start) ||
        (selected === 'vite' && html && vite && build)) return selected
    throw new PreviewError('所选类型缺少入口或运行脚本，请检查目录。')
  }
  if (pkg?.workspaces) throw new PreviewError('Select one app inside this workspace. 请指定应用子目录。')
  if (vite && start) throw new PreviewError('Multiple runtime options. 请用 --runtime vite 或 --runtime node 选择。')
  if (start) return 'node'
  if (vite && html && build) return 'vite'
  if (files.some(name => /^(?:Dockerfile|(?:docker-)?compose\.ya?ml|requirements\.txt|pyproject\.toml|go\.mod|pom\.xml)$/i.test(name)))
    throw new PreviewError('Mixed runtime. 请选择子目录或指定 --runtime static。')
  if (html && !pkg?.scripts?.build && !vite) return 'static'
  throw new PreviewError('No supported entry point. 请指定包含 index.html、Vite 构建脚本或 Node start 的目录。')
}

// Only use bytes read from the inspected file descriptor, never reopen files to build the ZIP.
export function read(path, limit) {
  const before = lstatSync(path)
  if (!before.isFile() || before.nlink !== 1 || realpathSync(path) !== path)
    throw new PreviewError('文件不是独立普通文件，已停止：' + JSON.stringify(path))
  if (before.size > limit) throw new PreviewError('文件或项目超出大小限制：' + JSON.stringify(path))
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || before.dev !== st.dev || before.ino !== st.ino || before.size !== st.size ||
        realpathSync(path) !== path) throw new PreviewError('文件已变化，请重新预览。')
    const data = Buffer.allocUnsafe(st.size)
    for (let offset = 0; offset < data.length;) {
      const n = readSync(fd, data, offset, data.length - offset, null)
      if (!n) throw new PreviewError('文件已变化，请重新预览。')
      offset += n
    }
    const after = fstatSync(fd)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.nlink !== 1) throw new PreviewError('文件已变化，请重新预览。')
    return data
  } finally { closeSync(fd) }
}

function collect(dir, selected, pack) {
  const root = realpathSync(dir)
  if (!lstatSync(root).isDirectory()) throw new PreviewError('Choose a directory.')
  const omitted = [], warnings = new Set(), names = new Set()
  const inspector = dataInspector()
  const entries = Object.create(null)
  let bytes = 0, inspected = 0, visited = 0
  function walk(prefix, depth, rules) {
    if (depth > 32) throw new PreviewError('Folder nesting exceeds the preview limit.')
    const current = resolve(root, prefix)
    if (realpathSync(current) !== current) throw new PreviewError('目录已变化，请重新预览。')
    const items = readdirSync(current, { withFileTypes: true })
    const active = [...rules]
    for (const name of ['.gitignore', '.deploypopignore']) {
      if (items.some(i => i.name === name)) {
        const text = read(join(current, name), 1024 * 1024).toString('utf8')
        active.push({ prefix, privacy: name === '.deploypopignore', match: ignore({ ignorecase: false }).add(text) })
      }
    }
    for (const item of items) {
      if (++visited > 20000) throw new PreviewError('Too many entries. Select a smaller app directory.')
      const name = item.name
      const path = prefix + name
      const lower = name.toLowerCase()
      const isDir = item.isDirectory()
      const sensitive = localData(name)
      const ignored = rule => rule.match.ignores(path.slice(rule.prefix.length) + (isDir ? '/' : ''))
      if (item.isFile() && /^\.env(?:\.|$)/i.test(name) && !active.some(r => r.privacy && ignored(r))) {
        const target = join(current, name)
        const st = lstatSync(target)
        if (st.nlink === 1 && st.size <= 65536) inspector.inspect(path, read(target, 65536))
      }
      if (sensitive && (item.isFile() || isDir)) inspector.entry(path, isDir)
      if (sensitive) warnings.add('Possible local data. Decide how to persist it before deployment.')
      if (item.isSymbolicLink() && /^(?:package\.json|index\.html|Dockerfile)$/i.test(name))
        throw new PreviewError('Project entry points must be regular files.')
      let reason
      if (item.isSymbolicLink() || (!isDir && !item.isFile())) reason = '链接或特殊文件'
      else if (name.startsWith('.') && !['.well-known', '.nvmrc', '.node-version'].includes(name)) reason = '隐藏文件'
      else if (generated.has(lower) && isDir) reason = '依赖或生成目录'
      else if (sensitive || excluded.test(name)) reason = '敏感文件或本地数据'
      else if (/[\x00-\x1f\x7f\\:\uFFFD]/.test(name) || name === '__proto__') reason = '不安全路径'
      else if (active.some(ignored)) reason = '忽略规则'
      if (item.isFile() && !sensitive && (!reason || (/\.sql$/i.test(name) && !active.some(ignored)))) inspector.entry(path, false)
      if (reason) { omitted.push({ path, reason }); continue }
      if (isDir) { walk(path + '/', depth + 1, active); continue }
      const key = path.normalize('NFC').toLowerCase()
      if (names.has(key)) throw new PreviewError('文件名归一化后冲突：' + JSON.stringify(path))
      names.add(key)
      if (names.size > 10000) throw new PreviewError('项目超过 10000 个文件，请排除生成文件。')
      const data = read(join(root, path), Math.min(maxBytes - inspected, path === 'package.json' ? 1048576 : maxBytes))
      inspected += data.length
      if (data.subarray(0, 16).toString('latin1') === 'SQLite format 3\0') {
        omitted.push({ path, reason: 'SQLite 文件' })
        inspector.sqlite(path)
        continue
      }
      inspector.inspect(path, data)
      bytes += data.length
      entries[path] = data
    }
  }
  walk('', 0, [])
  const analysis = inspector.result()
  let runtime, files
  try {
    // Do not treat an independent test package as another production entry.
    const pkg = manifest(entries['package.json'])
    const start = pkg?.scripts?.start
    const tests = new Set()
    if ((!selected || selected === 'node') && typeof start === 'string' && start.trim()) {
      for (const name of ['tests', 'test', '__tests__', 'spec']) {
        if (entries[name + '/package.json'] && !start.includes(name + '/')) tests.add(name)
      }
    }
    for (const path of Object.keys(entries)) {
      if (tests.has(path.split('/')[0])) {
        bytes -= entries[path].length
        delete entries[path]
        omitted.push({ path, reason: '独立测试项目' })
        continue
      }
      if (inspector.protects(path) || (typeof start === 'string' && (!selected || selected === 'node') &&
          analysis.status === 'explicit' && /^(?:media|data\/files)\//i.test(path))) {
        bytes -= entries[path].length
        delete entries[path]
        omitted.push({ path, reason: '可能的持久化数据' })
        continue
      }
      const data = entries[path]
      const text = data.toString('latin1')
      if (/\.[cm]?[jt]sx?$/.test(path) && /\.sync\s*\(\s*\{[^}]*force\s*:\s*true|\bdrop\s+(?:database|table)\b/i.test(text))
        warnings.add('发现可能删库或删表的代码，请先核对启动流程。')
      const reference = /(?:\.(?:md|rst)|(?:^|\/)package-lock\.json)$/i.test(path)
      for (const [type, pattern] of reference ? risks : sourceRisks) {
        const at = text.search(pattern)
        if (at >= 0) {
          // Never ship a risky root README as part of a Node app. A script
          // referencing it needs the normal fail-closed credential check.
          if (/^readme\.md$/i.test(path) && typeof start === 'string' && start.trim() &&
              (!selected || selected === 'node') && !/readme\.md/i.test(JSON.stringify(pkg.scripts))) {
            bytes -= entries[path].length
            delete entries[path]
            omitted.push({ path, reason: '说明文件含疑似敏感信息' })
            warnings.add('已排除包含疑似凭据的 README.md，请核对应用是否依赖它。')
            break
          }
          let line = 1
          for (let i = 0; i < at; i++) if (data[i] === 10) line++
          if (data[at] === 10) line++
          throw new PreviewError('检测到' + type + '，已阻止上传：' + JSON.stringify(path) + ':' + line + '。请移除凭据或排除此文件。')
        }
      }
    }
    files = Object.keys(entries).sort()
    if (!selected && files.some(path => path.endsWith('/package.json'))) throw new PreviewError('Nested package.json found. 请选择应用子目录或明确 --runtime。')
    runtime = classify(files, pkg, selected)
  } catch (err) {
    if (err instanceof PreviewError && (analysis.status !== 'none' || analysis.storage.length || analysis.variables.length || analysis.incomplete)) err.data = analysis
    throw err
  }
  // Only the basename or engine is sent. Neither a host path nor a project-defined mount
  // destination can enter the release API.
  const sqlite = analysis.storage.filter(item => item.kind === '数据库路径')
  const file = sqlite[0]?.path.match(/^data\/([A-Za-z0-9][A-Za-z0-9_-]{0,62}\.(?:db|sqlite|sqlite3))$/)?.[1]
  if (runtime === 'node' && analysis.status === 'explicit' && analysis.engines[0].name === 'SQLite' &&
      sqlite.length === 1 && file && !sqlite[0].example && files.includes(sqlite[0].file) &&
      /\.[cm]?[jt]sx?$/i.test(sqlite[0].file) && !analysis.incomplete && !files.some(path => /^data(?:\/|$)/i.test(path))) {
    analysis.sqlite_file = file
  } else if (runtime === 'node') {
    const engine = databasePlan(analysis, files)
    if (engine) analysis.database_engine = engine
  }
  const diagnostics = scanSite(files.map(path => ({ path, data: entries[path] })), runtime)
  for (const issue of diagnostics) warnings.add(issueText(issue))
  const report = { root, runtime, files, bytes, skipped: omitted.length, omitted, warnings: [...warnings], data: analysis }
  if (diagnostics.length) Object.assign(report, { diagnostics, repair: repairText(diagnostics) })
  if (!pack) return report
  const sorted = Object.create(null)
  for (const path of files) sorted[path] = entries[path]
  const zip = Buffer.from(zipSync(sorted, { level: 6, mtime: new Date(2000, 0, 1) }))
  if (zip.length > 25 * 1024 * 1024)
    throw Object.assign(new PreviewError('ZIP 超过 25 MiB，请用 .deploypopignore 排除非必要文件。'), { data: analysis })
  return { ...report, zip, digest: sha(zip) }
}

export const preview = (dir, selected) => collect(dir, selected, false)
export const snapshot = (dir, selected) => collect(dir, selected, true)
