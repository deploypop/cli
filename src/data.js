// Local hints only. Never evaluate project code, expand variables, or return source lines/values.
const drivers = new Map([
  ['sqlite', 'SQLite'], ['sqlite3', 'SQLite'], ['better-sqlite3', 'SQLite'], ['node:sqlite', 'SQLite'],
  ['@louislam/sqlite3', 'SQLite'], ['@prisma/adapter-better-sqlite3', 'SQLite'],
  ['mysql', 'MySQL'], ['mysql2', 'MySQL'], ['mariadb', 'MySQL'], ['pymysql', 'MySQL'],
  ['postgres', 'PostgreSQL'], ['postgresql', 'PostgreSQL'], ['pg', 'PostgreSQL'], ['pgsql', 'PostgreSQL'],
  ['@prisma/adapter-pg', 'PostgreSQL'], ['psycopg', 'PostgreSQL'], ['psycopg2', 'PostgreSQL'],
  ['mongodb', 'MongoDB'], ['mongoose', 'MongoDB']
])
const orms = new Map([
  ['@prisma/client', 'Prisma'], ['prisma', 'Prisma'], ['sequelize', 'Sequelize'], ['typeorm', 'TypeORM'],
  ['knex', 'Knex'], ['drizzle-orm', 'Drizzle'], ['drizzle-kit', 'Drizzle'], ['mongoose', 'Mongoose'],
  ['kysely', 'Kysely'], ['sqlalchemy', 'SQLAlchemy']
])
const key = /^(?:(?:\w+_)?(?:DB|DATABASE|MYSQL|POSTGRES(?:QL)?|SQLITE|MONGO(?:DB)?)_(?:URL|URI|DSN|CONNECTION(?:_STRING)?|DRIVER|TYPE|DIALECT|CLIENT|HOST(?:NAME)?|PORT|USER(?:NAME)?|PASSWORD|PASS|NAME|DB|DATABASE|DATABASE_NAME|SOCKET|FILE(?:NAME)?|PATH|DB_LOCATION)(?:_FILE)?|PG(?:HOST|PORT|USER|PASSWORD|DATABASE)|DIRECT_URL|SQLALCHEMY_DATABASE_URI)$/i
const dirKey = /^(?:\w+_)?(?:UPLOADS?|DATA|FILES?|MEDIA|ATTACHMENTS?|STORAGE)_(?:DIR(?:ECTORY)?|PATH|ROOT|FOLDER)$/i
const sample = /(?:^|[._-])(?:example|sample|template|dist)(?:[._-]|$)/i
const nonRuntime = /(?:^|\/)(?:__tests__|tests?|spec|fixtures?|docs?|e2e|cypress|examples?|samples?|benchmarks?)\/|\.(?:test|spec|min)\./i
const dbSuffix = /\.(?:db3?|sqlite[23]?)(?:-wal|-shm|-journal)?$/i
const storageDir = /^(?:uploads?|storage|attachments?)$/i
export const localData = name => dbSuffix.test(name) || storageDir.test(name)
const engine = value => drivers.get(value.toLowerCase())
const strengths = ['example', 'dependency', 'candidate', 'explicit']
const unique = (list, item) => {
  if (list.length < 36 && !list.some(x => x.file === item.file && x.kind === item.kind && x.path === item.path)) list.push(item)
}

export function dataInspector() {
  const engines = new Map(), tools = new Set(), variables = new Map()
  const storage = [], initialization = [], exclude = new Set()
  function protects(file) {
    const parts = file.normalize('NFC').toLowerCase().split('/')
    return parts.some((_, n) => exclude.has(parts.slice(0, n + 1).join('/')))
  }
  let incomplete = false, remaining = 12 * 1024 * 1024

  function hint(name, level, file, kind) {
    if (!name) return
    const previous = engines.get(name)
    if (!previous || strengths.indexOf(previous.level) < strengths.indexOf(level))
      engines.set(name, { name, level, file, kind })
  }
  function variable(name, source, file, custom = false) {
    if (!/^[a-zA-Z_][a-zA-Z_0-9]{0,79}$/.test(name)) return
    const purpose = dirKey.test(name) ? 'storage' : 'connection'
    if (!custom && purpose === 'connection' && !key.test(name)) return
    if (!variables.has(name)) {
      if (variables.size >= 64) { incomplete = true; return }
      variables.set(name, { name, purpose, sources: {} })
    }
    const sources = variables.get(name).sources
    if (!sources[source] || (source === 'code' && /\.[cm]?[jt]sx?$/i.test(file))) sources[source] = file
  }
  function store(path, kind, file, protect = false) {
    path = path.replace(/^\.\//, '').replace(/\/$/, '')
    // A literal in source is a hint, never a path to open or resolve outside this snapshot.
    if (path.length > 180 || !/^\/?[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.split('/').some(p => p === '..' || p === '.')) return
    const existing = storage.find(item => item.path === path)
    if (existing && protect && kind === '数据库路径') {
      // A local copy or template must not hide the actual runtime reference.
      Object.assign(existing, { kind, file })
      delete existing.example
    } else if (!existing) {
      if (storage.length >= 36) incomplete = true
      unique(storage, { kind, path, file, ...(!protect ? { example: true } : {}) })
    }
    if (protect && !path.startsWith('/')) exclude.add(path.normalize('NFC').toLowerCase())
  }
  function entry(file, directory) {
    const base = file.split('/').pop()
    if (directory && storageDir.test(base)) store(file, '本地目录', file, true)
    if (!directory && dbSuffix.test(base)) {
      store(file, '本地库文件', file, true)
      if (/\.sqlite/i.test(base)) hint('SQLite', 'candidate', file, '文件名')
    }
    if (!nonRuntime.test(file) && /(?:^|\/)(?:migrations?\/[^/]+|(?:schema|init|seed|patch[-_][^/]+)\.sql$|alembic\.ini$)/i.test(file))
      unique(initialization, { kind: '迁移或初始化文件', file })
  }

  function inspect(file, data) {
    const base = file.split('/').pop()
    if (nonRuntime.test(file)) return
    const env = /^\.env(?:\.|$)/i.test(base)
    if (!env && !/\.(?:[cm]?[jt]sx?|prisma|php|py|go|rb|java|properties|toml|ya?ml)$|^(?:package|composer|ormconfig|database|config)\.json$|^requirements.*\.txt$/i.test(base)) return
    if (data.length > 1024 * 1024 || data.length > remaining) { incomplete = true; return }
    remaining -= data.length
    const text = data.toString('utf8')
    const example = sample.test(base) || /^\.env\.test(?:\.|$)/i.test(base) || /^(?:docker-)?compose[.-]/i.test(base)
    const source = example ? 'example' : env ? 'local' : 'code'
    const add = (value, kind, level = 'explicit') =>
      hint(engine(value), example ? 'example' : level, file, kind)
    const init = kind => unique(initialization, { kind, file })
    function setting(name, value) {
      variable(name, source, file)
      if (key.test(name) && /(?:URL|URI|DSN|DRIVER|CONNECTION|CLIENT|TYPE|DIALECT)$/i.test(name)) {
        const scheme = value.split(/[:+]/, 1)[0]
        add(scheme === 'file' ? 'sqlite' : scheme, '变量类型', 'candidate')
      }
      // Local settings may name private directories. Match only against the in-memory
      // project file list. Never print the value or follow it on disk.
      if (!example && dirKey.test(name) && /^(?:\.\/)?[\w.-]+(?:\/[\w.-]+)*\/?$/.test(value))
        exclude.add(value.replace(/^\.\//, '').replace(/\/$/, '').toLowerCase())
    }
    if (env) {
      for (const field of text.matchAll(/^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w{0,79})[ \t]*=[ \t]*["']?([^\s"'#]*)/gm))
        setting(field[1], field[2])
      return
    }
    const imports = new Set()
    for (const m of text.matchAll(/(?:\bfrom\s+|\brequire\(\s*|\bimport\s+)["']?([@\w:/.-]+)/g)) {
      const dep = m[1].replace(/\/promise$/, '')
      if (orms.has(dep)) tools.add(orms.get(dep))
      if (engine(dep)) imports.add(engine(dep))
    }
    // Driver collections (e.g. connection probes) alone cannot select the app's backend.
    const adapters = imports.size > 1 && !/\b(?:DB_|DATABASE_|MYSQL_HOST|SQLITE_(?:DB|PATH|FILE)|PGHOST|MONGODB_URI)/.test(text)
    for (const name of imports) hint(name, example ? 'example' : 'dependency', file, '导入驱动')
    if (base === 'package.json') {
      let pkg
      try { pkg = JSON.parse(text) } catch { return }
      for (const dep of Object.keys({ ...pkg?.devDependencies, ...pkg?.dependencies })) {
        if (orms.has(dep)) tools.add(orms.get(dep))
        add(dep, '驱动依赖', 'dependency')
      }
      for (const [name, command] of Object.entries(pkg?.scripts ?? {})) {
        if (typeof command === 'string' && /migrat|db[: ](?:push|seed|init|sync)|setup[-:][\w-]*db|seed\b/i.test(name + ' ' + command))
          init('package.json 脚本')
      }
      return
    }
    if (/^requirements.*\.txt$/i.test(base)) {
      for (const line of text.split('\n')) {
        const dep = line.match(/^([a-z0-9_-]+)/i)?.[1]?.toLowerCase()
        if (!dep) continue
        if (orms.has(dep)) tools.add(orms.get(dep))
        add(dep.replace(/-binary$/, ''), '驱动依赖', 'dependency')
      }
      return
    }
    if (base.endsWith('.prisma')) tools.add('Prisma')
    if (/^knexfile\./i.test(base)) tools.add('Knex')
    if (/^drizzle\.config\./i.test(base)) tools.add('Drizzle')
    if (/^schema\.rb$/.test(base)) init('表结构')
    for (const m of text.matchAll(/\b(?:const|let|var)\s*\{([^{}]{1,1500})\}\s*=\s*process\.env/g)) {
      for (const field of m[1].split(',')) variable(field.trim().split(/[\s:=]/)[0], source, file)
    }
    if (/(?:^|\/)(?:prisma|db|database)\/seed\.[jt]s$/.test(file)) init('种子脚本')
    const hasMulter = /\bmulter\b/.test(text)
    const driverOptions = /\b(?:switch\s*\(DB_DRIVER|connections['"]\s*=>)/.test(text)
    let dataDir
    let inComment = false
    for (const raw of text.split('\n')) {
      if (raw.length > 8192) { incomplete = true; continue }
      const line = raw.trim()
      if (!line || line.startsWith('#') || line.startsWith('//')) continue
      if (inComment || line.startsWith('/*')) { inComment = !line.includes('*/'); continue }
      if (/\.ya?ml$|\.properties$/i.test(base)) {
        const field = line.match(/^(?:export\s+|-\s*)?([A-Za-z_]\w{0,79})\s*[:=]\s*["']?([^\s"'#]*)/)
        if (field) setting(field[1], field[2])
      }
      for (const m of line.matchAll(/(?:\bprocess\.env\.|\b(?:process\.env|os\.environ)\[["']|\b(?:env|getenv|os\.environ\.get|os\.Getenv)\(\s*["']|\$\{)([A-Za-z_]\w{0,79})/g))
        variable(m[1], source, file, !m[0].startsWith('${') &&
          /(?:connectionString|dsn|(?:directUrl|url)(?=\s*[:=]\s*env\())\s*[:=]/i.test(line))
      for (const m of line.matchAll(/\b(?:provider|dialect|type|client|driver|ENGINE|DB_DRIVER|DB_CONNECTION)["']?\s*(?:=>|[:=,])\s*["'](?:django\.db\.backends\.)?([\w-]+)["']/gi)) {
        if (/driver/i.test(m[0]) && driverOptions) add(m[1], '可选驱动', 'candidate')
        else add(m[1], '数据库配置')
        if (m[0].includes('django.db.backends.')) tools.add('Django ORM')
      }
      const protocol = line.match(/\b(postgres(?:ql)?|mysql2?|mariadb|sqlite|mongodb)(?:\+\w+)?:\/\//i)
      if (/\b(?:Database|sqlite3)\(/.test(line) && imports.has('SQLite') && !adapters) add('sqlite', 'SQLite 调用')
      if (/\bnew (?:Pool|Client)\(/.test(line) && imports.has('PostgreSQL') && !adapters) add('pg', 'PostgreSQL 调用')
      if (protocol && !adapters) add(protocol[1], '连接协议', 'candidate')
      if (!adapters) {
        if (/\b(?:sqlite3?\.(?:connect|Database)|DatabaseSync\(|sqlite_version\()/i.test(line)) add('sqlite', 'SQLite 调用')
        if (/\bmysql2?\.create(?:Pool|Connection)\(/i.test(line)) add('mysql', 'MySQL 调用')
        if (/\b(?:pg\.(?:Pool|Client)|PrismaPg|postgres|psycopg2?\.connect)\(/.test(line)) add('pg', 'PostgreSQL 调用')
        if (/\b(?:mongoose\.connect|MongoClient)\(/.test(line)) add('mongodb', 'MongoDB 调用')
      }
      if (/\b(?:sequelize\.sync|init_db|create_all|runMigrations|migrate)\s*\(|\bCREATE TABLE\b/i.test(line)) init('初始化调用')
      if (/\bDB_RUN_MIGRATIONS\b/.test(line)) init('迁移开关')
      const parent = /(?:data_?dir\s*(?:,|\.DIRECTORY_SEPARATOR\.)|data_dir\s*\/)/i.test(line) ? dataDir : null
      for (const m of line.matchAll(/["'`](?:file:)?((?:\.?\/)?[\w./-]+\.(?:db3?|sqlite[23]?))["'`?]/gi)) {
        // Resolve only a literal data/ child of the working directory. In a
        // nested module __dirname may point somewhere other than the app root.
        const joined = /\bpath\.(?:join|resolve)\(\s*(?:(__dirname|process\.cwd\(\))\s*,\s*)?["'](?:\.\/)?data["']\s*,\s*$/.exec(line.slice(0, m.index))
        const folder = joined ? (joined[1] === '__dirname' ? file.slice(0, file.lastIndexOf('/') + 1) : '') + 'data' : parent
        const path = folder ? folder + '/' + m[1] : line.includes('database_path(') ? 'database/' + m[1] : m[1]
        store(path, '数据库路径', file, !example)
        if (!example && /^(?:\.\/)?data\//.test(path)) exclude.add('data')
        add('sqlite', '数据库路径', 'candidate')
      }
      const dir = line.match(/\b(data_?dir|uploads?_?(?:dir(?:ectory)?|path|folder|root)|media_root|files_dir|attachments?_dir|storage_?(?:dir|path))\b(?:["']\s*,|["']?\s*[:=])/i)
      const multer = hasMulter && line.match(/\b(?:dest|destination)\s*:/)
      const disk = line.match(/storage_path\(['"]app\//)
      if (dir || multer || disk) {
        const expression = line.slice((dir || multer || disk).index).split(';', 1)[0]
        const literal = expression.match(/(?:[:=]|\|\||\?\?|\.join\(|storage_path\(|DIRECTORY_SEPARATOR\.|\/\s|\+\s|,\s)\s*["'`]((?:\.?\/)?[\w./-]+)["'`]/)
        if (!literal || /\.(?:js|ts|php|py|db|sqlite3?)$/i.test(literal[1])) continue
        let path = literal[1].replace(/^\.\//, '').replace(/\/$/, '')
        if (disk) path = 'storage/' + path
        else if (parent) path = parent + '/' + path
        else if (/__dirname\s*(?:\+|,)/.test(expression)) path = file.slice(0, file.lastIndexOf('/') + 1) + path.replace(/^\//, '')
        if (/^data_?dir$/i.test(dir?.[1])) dataDir = path
        store(path, '目录配置', file, !example)
      }
    }
  }
  function result() {
    const list = [...engines.values()].sort((a, b) => strengths.indexOf(b.level) - strengths.indexOf(a.level))
    const vars = [...variables.values()]
    const active = list.filter(e => e.level === 'explicit' || e.level === 'candidate')
    const status = active.length > 1 || (!active.length && list.length > 1) ? 'ambiguous'
      : list[0]?.level === 'explicit' ? 'explicit'
      : list.length || tools.length || vars.some(v => v.purpose === 'connection') || initialization.length ? 'candidate' : 'none'
    return { status, engines: list, tools: [...tools].sort(), variables: vars, storage, initialization, incomplete }
  }
  function sqlite(file) {
    hint('SQLite', 'candidate', file, '文件头')
    store(file, '本地库文件', file, true)
    for (const suffix of ['-shm', '-wal', '-journal']) exclude.add(file.normalize('NFC').toLowerCase() + suffix)
  }
  return { entry, inspect, result, protects, sqlite }
}

// A managed server is appropriate only when the shipped Node source selects
// the engine and refers to a supported connection contract. Never forward
// values, arbitrary environment keys, or service addresses to the API.
export function databasePlan(data, files) {
  const primary = data.engines[0]
  const engine = { MySQL: 'mysql', PostgreSQL: 'postgresql' }[primary?.name]
  if (!engine || data.status !== 'explicit' || data.incomplete) return
  const shipped = new Set(files)
  const runtime = file => shipped.has(file) && /\.(?:[cm]?[jt]sx?|prisma)$/i.test(file)
  if (!runtime(primary.file)) return
  const names = new Set(data.variables.filter(v => runtime(v.sources.code)).map(v => v.name))
  const pg = engine === 'postgresql'
  const supported = [
    ['DATABASE_URL', 'DB_URL', 'DB_CONNECTION_STRING', ...(pg ? ['POSTGRES_URL', 'POSTGRESQL_URL'] : ['MYSQL_URL'])],
    ['DB_HOST', 'DB_USER|DB_USERNAME', 'DB_PASSWORD|DB_PASS', 'DB_DATABASE|DB_NAME|DB_DATABASE_NAME'],
    ...(pg ? [['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE'], ['POSTGRES_HOST', 'POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB']]
      : [['MYSQL_HOST', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE|MYSQL_DB']])
  ]
  if (supported[0].some(name => names.has(name)) ||
      supported.slice(1).some(group => group.every(key => key.split('|').some(name => names.has(name))))) return engine
}

export function dataSummary(data) {
  const labels = { explicit: '明确', candidate: '候选', ambiguous: '多种可能，需核对', none: '未发现数据库线索' }
  const levels = { example: '示例', dependency: '依赖', candidate: '候选', explicit: '明确' }
  const lines = ['数据库 · ' + labels[data.status]]
  for (const e of data.engines) lines.push('  ' + e.name + ' · ' + levels[e.level] + ' · ' + e.kind + ' ' + JSON.stringify(e.file))
  if (data.tools.length) lines.push('数据访问 · ' + data.tools.join('、'))
  for (const [source, label] of [['code', '代码引用'], ['local', '本地变量名'], ['example', '仅示例']]) {
    const names = data.variables.filter(v => v.sources[source] && (source !== 'example' || !v.sources.code && !v.sources.local)).map(v => v.name)
    if (names.length) lines.push(label + ' · ' + names.join('、'))
  }
  for (const item of data.storage.slice(0, 8)) lines.push((item.example ? '示例 ' : '') + item.kind + ' · ' + JSON.stringify(item.path) + ' ← ' + JSON.stringify(item.file))
  if (data.storage.length > 8) lines.push('还有其他路径，请用 preview --json 核对。')
  for (const item of data.initialization.slice(0, 3)) lines.push(item.kind + ' · ' + JSON.stringify(item.file))
  if (data.initialization.some(item => /\.sql$/i.test(item.file))) lines.push('SQL 文件已排除。请核对启动或升级是否依赖这些文件。')
  if (data.incomplete) lines.push('仅完成部分静态检查，请核对未分析的配置。')
  if (data.database_engine) {
    lines.push('计划自动创建或复用独立 ' + (data.database_engine === 'mysql' ? 'MySQL' : 'PostgreSQL') + '，启动时注入业务账号和连接变量。')
    lines.push('默认首次使用空库，只有单独确认迁移才会导入本机数据和绑定附件。更新和代码回滚复用当前库，请核对启动脚本。')
  } else if (data.sqlite_file) {
    lines.push('计划自动创建或复用 SQLite · data/' + data.sqlite_file + '，只保留 data/ 下的数据和附件。')
    lines.push('默认首次使用空库，只有单独确认迁移才会导入本机数据。更新时会短暂停机，代码回滚不恢复数据。')
  } else if (data.status !== 'none' || data.storage.length || data.variables.length || data.incomplete)
    lines.push('仅本机识别。请核对连接和持久化需求。平台不会自动建库、绑定、导入、迁移或挂卷，运行时写入可能丢失。')
  return lines
}
