import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, sep } from 'node:path'
import ignore from 'ignore'
import { Notice } from './auth.js'
import { excluded, read, risks } from './preview.js'

const limit = 47 * 1024 * 1024
const sha = b => createHash('sha256').update(b).digest('hex')
const invalid = () => { throw new Notice('无法安全制作迁移快照。请核对本机连接、文件权限、忽略规则和 47 MiB 总量限制。') }

// Resolve only absolute tools outside the project. Do not source dotenv,
// inherit client options, run a shell or forward native diagnostics.
function tool(root, cwd, name, args, env = {}, input) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(dir) || !existsSync(join(dir, name))) continue
    const file = realpathSync(join(dir, name))
    if (file.startsWith(root + sep) || !lstatSync(file).isFile()) continue
    const result = spawnSync(file, args, {
      cwd, env: { HOME: cwd, LC_ALL: 'C', ...env }, input, timeout: 90000, maxBuffer: limit
    })
    if (result.status !== 0 || result.error) throw new Notice(name + ' 快照失败，请检查工具版本、本机读权限和大小。未上传。')
    return result.stdout
  }
  throw new Notice('迁移需要本机工具 ' + name + '，请安装到 PATH 后重试。')
}

function connection(root, engine, allowed) {
  if (!allowed('.env') || !existsSync(join(root, '.env'))) return
  const vars = new Map()
  for (const line of read(join(root, '.env'), 65536).toString().split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/)
    if (!m || !/^(?:DATABASE_URL|DB_|MYSQL_|PG|POSTGRES)/.test(m[1])) continue
    if (vars.has(m[1])) invalid()
    vars.set(m[1], m[2].replace(/^(['"])(.*)\1$/, '$2'))
  }
  function pick(keys) {
    const values = new Set(keys.split(' ').filter(k => vars.has(k)).map(k => vars.get(k)))
    if (values.size > 1) invalid()
    return [...values][0]
  }
  const pg = engine === 'postgresql'
  const url = pick('DATABASE_URL DB_URL DB_CONNECTION_STRING ' + (pg ? 'POSTGRES_URL POSTGRESQL_URL' : 'MYSQL_URL'))
  let host = pick(pg ? 'DB_HOST PGHOST POSTGRES_HOST' : 'DB_HOST MYSQL_HOST')
  let port = pick(pg ? 'DB_PORT PGPORT POSTGRES_PORT' : 'DB_PORT MYSQL_PORT')
  let user = pick('DB_USER DB_USERNAME ' + (pg ? 'PGUSER POSTGRES_USER' : 'MYSQL_USER'))
  let password = pick('DB_PASS DB_PASSWORD ' + (pg ? 'PGPASSWORD POSTGRES_PASSWORD' : 'MYSQL_PASSWORD'))
  let db = pick('DB_DATABASE DB_NAME DB_DATABASE_NAME ' + (pg ? 'PGDATABASE POSTGRES_DB' : 'MYSQL_DATABASE MYSQL_DB'))
  if (url) {
    const u = new URL(url)
    if (!(pg ? /^postgres(ql)?:$/ : /^mysql2?:$/).test(u.protocol) || u.search || u.hash || host || user || db || port || password) invalid()
    host = u.hostname
    port = u.port
    user = decodeURIComponent(u.username)
    password = decodeURIComponent(u.password)
    db = decodeURIComponent(u.pathname.slice(1))
  }
  if (!['127.0.0.1', 'localhost'].includes(host)) return
  port ||= pg ? '5432' : '3306'
  if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535 ||
      !db || !user || ![db, user].every(v => /^[a-zA-Z0-9_][\w.-]{0,62}$/.test(v)) ||
      /[\0\r\n$]/.test(password || '') || /^(?:mysql|information_schema|performance_schema|sys|template[01])$/i.test(db)) invalid()
  return { port, db, user, password: password || '' }
}

// Hash the multiset of COPY rows (including table/columns), sequence
// positions or complete INSERT statements, independent of physical row order.
export function rowsDigest(text, pg) {
  const hashes = []
  let copy
  for (const line of text.split('\n')) {
    if (copy) {
      if (line === '\\.') copy = undefined
      else hashes.push(sha(copy + '\0' + line))
    } else if (pg && line.startsWith('COPY ') && line.endsWith(' FROM stdin;')) {
      copy = line
      hashes.push(sha(line))
    } else if (pg ? line.startsWith('SELECT pg_catalog.setval(')
      : line.startsWith('INSERT INTO ') || line.startsWith('CREATE TABLE ')) hashes.push(sha(line))
  }
  if (copy || !hashes.length) throw new Notice('未找到可核验的数据行或表，请检查源库和导出格式。')
  return sha(hashes.sort().join(''))
}

function exportDB(root, cwd, plan) {
  const run = (...args) => tool(root, cwd, ...args)
  if (plan.sqlite) {
    writeFileSync(join(cwd, 'db'), plan.main, { mode: 0o600 })
    if (plan.wal) writeFileSync(join(cwd, 'db-wal'), plan.wal, { mode: 0o600 })
    const check = run('sqlite3', ['-batch', '-bail', '-init', '/dev/null', 'db', 'PRAGMA integrity_check;', '.backup snapshot'])
    if (check.toString().trim() !== 'ok') invalid()
    const bytes = read(join(cwd, 'snapshot'), limit)
    return { bytes, digest: sha(bytes) }
  }
  const { db, user, port, password } = plan.conn
  if (plan.engine === 'postgresql') {
    const bytes = run('pg_dump', ['-w', '-Fc', '--no-owner', '--no-privileges', '--no-tablespaces', '--no-publications',
      '--no-subscriptions', '-h', '127.0.0.1', '-p', port, '-U', user, '-d', db], { PGPASSWORD: password, PGTZ: 'UTC', PGCLIENTENCODING: 'UTF8' })
    const rows = run('pg_restore', ['--data-only', '--no-owner', '--no-privileges', '-f', '-'], {}, bytes)
    return { bytes, digest: rowsDigest(rows.toString(), true) }
  }
  const bytes = run('mysqldump', ['--no-defaults', '--protocol=tcp', '--single-transaction', '--quick', '--hex-blob',
    '--skip-extended-insert', '--complete-insert', '--skip-comments', '--skip-lock-tables', '--skip-add-locks',
    '--set-gtid-purged=OFF', '--no-tablespaces', '--skip-add-drop-table', '--default-character-set=utf8mb4',
    '-h', '127.0.0.1', '-P', port, '-u', user, db], { MYSQL_PWD: password })
  return { bytes, digest: rowsDigest(bytes.toString(), false) }
}

function policy(root, prefix, parent = () => true) {
  const file = join(root, prefix, '.deploypopignore')
  if (!existsSync(file)) return parent
  const match = ignore({ ignorecase: false }).add(read(file, 1048576).toString())
  return path => parent(path) && !match.ignores(path.slice(prefix.length))
}

function files(root, plan) {
  const list = []
  let remaining = limit
  function walk(prefix, allow, depth) {
    const dir = join(root, prefix.slice(0, -1))
    if (depth > 16 || realpathSync(dir) !== dir || !lstatSync(dir).isDirectory()) invalid()
    allow = policy(root, prefix, allow)
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = item.name
      const path = prefix + name
      if (['.gitkeep', '.DS_Store', '.deploypopignore', '.gitignore'].includes(name)) continue
      if (name.startsWith('.') || /[\x00-\x1f\x7f\\:\uFFFD]/.test(name) || excluded.test(name) ||
          /\.(?:sqlite3?|db)(?:-.+)?$/i.test(name) || !allow(path + (item.isDirectory() ? '/' : ''))) invalid()
      if (item.isDirectory()) { walk(path + '/', allow, depth + 1); continue }
      if (!item.isFile() || list.length >= 5000) invalid()
      const data = read(join(root, path), remaining)
      remaining -= data.length
      if (data.subarray(0, 16).toString('latin1') === 'SQLite format 3\0' ||
          risks.some(([, pattern]) => pattern.test(data.toString('latin1')))) invalid()
      list.push({ path, digest: sha(data), bytes: data.toString('base64') })
    }
  }
  for (const dir of plan.dirs) walk(dir + '/', dir.startsWith('data/') ? plan.dataPolicy : plan.allow, 0)
  return list
}

function prepare(root, snap, print) {
  const { database_engine: engine, sqlite_file: file } = snap.data
  if (!engine && !file) return
  const allow = policy(root, '')
  const sqlite = file && 'data/' + file
  const conn = engine && connection(root, engine, allow)
  if (sqlite ? !existsSync(join(root, sqlite)) : !conn) {
    if (engine) print('未找到可迁移的回环地址 .env 连接。继续将创建空库，不迁移附件。')
    return
  }
  const dataPolicy = sqlite && policy(root, 'data/', allow)
  if (sqlite && (!dataPolicy('data/' + file) || !allow('data/'))) invalid()
  const extra = ['uploads', 'attachments', 'media'].filter(d => existsSync(join(root, d)))
  if (extra.length > 1) throw new Notice('有多个附件根目录，当前只支持一个独立附件卷。未上传。')
  const dirs = [...extra]
  if (sqlite) {
    for (const dir of ['data/files', 'data/uploads', 'data/attachments']) {
      if (existsSync(join(root, dir))) dirs.push(dir)
    }
  }
  for (const d of dirs) {
    if (!(d.startsWith('data/') ? dataPolicy : allow)(d + '/') || snap.files.some(f => f.startsWith(d + '/'))) invalid()
  }
  if (snap.warnings.some(w => w.includes('可能删库'))) throw new Notice('检测到可能清空数据的代码，迁移已暂停。请先核对启动流程。')
  print('若要从空库开始，可取消后使用 deploypop deploy --empty。')
  print('本机来源 ' + (sqlite || engine + ' · .env · 回环端口 ' + conn.port + ' · ' + conn.db) +
    '，附件范围 ' + (dirs.join('、') || '无') + '。范围外文件不迁移。')
  return { allow, dataPolicy, dirs, sqlite, conn, engine: engine || 'sqlite', directory: extra[0] || '' }
}

export async function migration(root, snap, { ask, print }) {
  let cwd
  try {
    const plan = prepare(root, snap, print)
    if (!plan) return
    if (!/^(y|yes|是)$/i.test(await ask('请暂停源端写入，确认信任应用及其启动脚本。制作首次迁移快照？拒绝将取消发布 [y/N] '))) return false
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'deploypop-')))
    const attachments = files(root, plan)
    const readWal = () => {
      const path = plan.sqlite + '-wal'
      if (!existsSync(join(root, path))) return
      if (!plan.dataPolicy(path)) invalid()
      return read(join(root, path), limit - plan.main.length)
    }
    if (plan.sqlite) {
      if (existsSync(join(root, plan.sqlite + '-journal'))) invalid()
      plan.main = read(join(root, plan.sqlite), limit)
      if (plan.main.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0') invalid()
      plan.wal = readWal()
    }
    const { bytes, digest } = exportDB(root, cwd, plan)
    if (plan.sqlite && (!read(join(root, plan.sqlite), limit).equals(plan.main) ||
        !(readWal() || Buffer.alloc(0)).equals(plan.wal || Buffer.alloc(0)) || existsSync(join(root, plan.sqlite + '-journal')))) invalid()
    if (JSON.stringify(files(root, plan)) !== JSON.stringify(attachments)) invalid()
    if (bytes.length + attachments.reduce((n, a) => n + Buffer.from(a.bytes, 'base64').length, 0) > limit) invalid()
    const body = Buffer.from(JSON.stringify({ version: 1, engine: plan.engine, directory: plan.directory,
      database: bytes.toString('base64'), digest, files: attachments }))
    if (body.length > 64 * 1024 * 1024) invalid()
    print('数据库快照 ' + bytes.length + ' 字节，附件 ' + attachments.length + ' 个，独立迁移包 ' + body.length + ' 字节。')
    for (const f of attachments) print('  数据 · ' + JSON.stringify(f.path))
    return { body, digest: sha(body) }
  } catch (err) {
    if (err instanceof Notice) throw err
    invalid()
  } finally {
    if (cwd) rmSync(cwd, { recursive: true, force: true })
  }
}
