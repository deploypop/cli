import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { preview } from '../src/preview.js'

const cli = fileURLToPath(new URL('../bin/deploypop.js', import.meta.url))
const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })

function project(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'deploypop-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), typeof data === 'string' ? data : JSON.stringify(data))
  }
  return root
}

test('static site without Git, sorted file names and UTF-8 bytes', t => {
  const root = project(t, { 'index.html': 'v1', 'assets/copy.txt': '好' })
  const r = run(root, 'preview', '.', '--json')
  assert.equal(r.status, 0, r.stderr)
  const result = JSON.parse(r.stdout)
  assert.equal(result.runtime, 'static')
  assert.deepEqual(result.files, ['assets/copy.txt', 'index.html'])
  assert.equal(result.bytes, 5)
  assert.match(run(root).stdout, /No build or upload/)
})
test('Vite takes precedence over the index.html fallback', t => {
  const root = project(t, { 'index.html': '', 'src/main.ts': '', 'package.json':
    { devDependencies: { vite: '^6' }, scripts: { build: 'tsc && vite build' } } })
  assert.equal(preview(root).runtime, 'vite')
})
test('Node without executing lifecycle scripts', t => {
  const root = project(t, { 'server.js': 'throw Error()', 'package.json': {
    scripts: { start: 'node server.js', postinstall: 'exit 1' }, dependencies: { express: '*', pg: '*' } } })
  assert.equal(preview(root).runtime, 'node')
})
test('ignore dependencies, secrets, local data, caches and symlinks', t => {
  const root = project(t, { 'index.html': 'OK', '.env.local': 'ignore', 'secrets.json': 'test',
    'node_modules/module/index.js': '', 'keys/key.pem': '', '.git/config': '', 'uploads/invoice.pdf': '',
    'test.sqlite3-wal': '', 'db/main.db': '', 'dist/index.html': '', 'config/production.env': '' })
  symlinkSync(root, join(root, 'linked'))
  const report = preview(root)
  assert.deepEqual(report.files, ['index.html'])
  assert.equal(report.skipped, 11)
  assert.equal(report.warnings.length, 1)
  assert.equal(report.bytes, 2)
})
test('unknown, mixed and nested projects produce actionable errors', t => {
  for (const files of [{}, { 'Dockerfile': '', 'index.html': '' }, { 'package.json': { workspaces: ['apps/*'] } },
    { 'index.html': '', 'sub/package.json': {} }, { 'index.html': '', 'package.json': { dependencies: { vite: '*' },
      scripts: { start: 'node server.js', build: 'vite build' } } }]) {
    assert.throws(() => preview(project(t, files)), /entry point|runtime|workspace|Nested/)
  }
})
test('malformed package metadata is never echoed', t => {
  const root = project(t, { 'package.json': 'DO_NOT_PRINT' })
  const r = run(root, 'preview', '--json')
  assert.equal(r.status, 1)
  assert.deepEqual(JSON.parse(r.stderr), { error: 'Cannot parse package.json.' })
  assert.equal(r.stdout, '')
})
test('noninteractive deployment and unknown flags fail closed', t => {
  const root = project(t, { 'index.html': '' })
  for (const cmd of ['link', 'unlink', 'deploy', '--force']) assert.equal(run(root, cmd).status, 1)
})
test('a linked manifest cannot silently downgrade a project to a static site', t => {
  const root = project(t, { 'index.html': '', 'manifest.json': '{}' })
  symlinkSync('manifest.json', join(root, 'package.json'))
  assert.throws(() => preview(root), /regular files/)
})

test('local settings and examples report only names, fixed types and source paths', t => {
  const root = project(t, {
    'index.html': '', '.gitignore': '.env',
    '.env': 'DATABASE_URL=postgresql://hidden.invalid/databaseCanary\nDB_PASSWORD=localCanary',
    '.env.example': 'DATABASE_URL=mysql://sample.invalid/demo\nMYSQL_PASSWORD=exampleCanary',
    'src/config.ts': 'const url = process.env.DATABASE_URL',
    'test/fake.js': 'const options = { dialect: "sqlite" }',
    'docs/config.py': 'import sqlite3'
  })
  const json = run(root, 'preview', '--json')
  assert.equal(json.status, 0)
  const { data } = JSON.parse(json.stdout)
  assert.equal(data.status, 'candidate')
  assert.deepEqual(data.engines.map(e => [e.name, e.level]), [['PostgreSQL', 'candidate'], ['MySQL', 'example']])
  assert.deepEqual(data.variables.find(v => v.name === 'DATABASE_URL').sources,
    { code: 'src/config.ts', example: '.env.example', local: '.env' })
  const output = run(root, 'preview').stdout
  assert.match(output, /仅示例 · MYSQL_PASSWORD/)
  assert.doesNotMatch(json.stdout + output, /Canary|invalid|:\/\//)
})

test('a template alone is never a selected database, and ignored or linked settings are not read', t => {
  const root = project(t, {
    'index.html': '', '.env.example': 'DATABASE_URL=file:./sample.db',
    '.deploypopignore': '.env.prod', '.env.prod': 'PGUSER=private',
    'secrets.txt': 'MYSQL_PASSWORD=private'
  })
  symlinkSync('secrets.txt', join(root, '.env'))
  const { data } = preview(root)
  assert.equal(data.status, 'candidate')
  assert.deepEqual(data.variables.map(v => v.name), ['DATABASE_URL'])
  assert.equal(data.engines[0].level, 'example')
})

test('Prisma schema, custom variable and excluded migration are visible even without a supported runtime', t => {
  const root = project(t, {
    'prisma/schema.prisma': 'datasource db { provider = "postgresql"\n url = env("BILLING_LINK") }',
    'prisma/migrations/001/migration.sql': 'privateCanary'
  })
  const r = run(root, 'preview', '--json')
  assert.equal(r.status, 1)
  const { error, data } = JSON.parse(r.stderr)
  assert.match(error, /entry point/)
  assert.equal(data.status, 'explicit')
  assert.equal(data.engines[0].name, 'PostgreSQL')
  assert.deepEqual(data.tools, ['Prisma'])
  assert.equal(data.variables[0].name, 'BILLING_LINK')
  assert.equal(data.initialization[0].file, 'prisma/migrations/001/migration.sql')
  assert.doesNotMatch(r.stderr, /Canary/)
})

test('ignore UI labels, route rewrites and optional probes when finding app storage', t => {
  const root = project(t, {
    'index.html': '', 'seed.js': 'const id = "upload-settings-backup"',
    'config.js': 'const redirect = { destination: "/path" }; const url = process.env.PUBLIC_URL'
  })
  assert.equal(preview(root).data.status, 'none')
  writeFileSync(join(root, 'probes.js'), "const mysql = require('mysql2'); const pg = require('pg'); mysql.createConnection({})")
  writeFileSync(join(root, 'store.js'), "const db = new DatabaseSync('data/app.sqlite')")
  const { data } = preview(root)
  assert.equal(data.status, 'explicit')
  assert.equal(data.engines[0].name, 'SQLite')
  assert.deepEqual(data.storage.map(s => s.path), ['data/app.sqlite'])
})

test('Knex, Drizzle, TypeORM and Sequelize signal choices without executing configuration', t => {
  for (const [file, code, tool, engine] of [
    ['knexfile.js', "client: 'mysql2'", 'Knex', 'MySQL'],
    ['drizzle.config.ts', "dialect: 'postgresql'", 'Drizzle', 'PostgreSQL'],
    ['src/db.ts', "import {DataSource} from 'typeorm'; new DataSource({type:'mysql'})", 'TypeORM', 'MySQL'],
    ['db.js', "const Sequelize = require('sequelize'); const options = {dialect:'sqlite'}", 'Sequelize', 'SQLite']
  ]) {
    const { data } = preview(project(t, { 'index.html': '', [file]: "throw Error('must never run')\n" + code }))
    assert.equal(data.status, 'explicit')
    assert.deepEqual(data.tools, [tool])
    assert.equal(data.engines[0].name, engine)
  }
})

test('blocked inline database credentials never enter diagnostics', t => {
  for (const value of ["url: 'mysql://user:dbCanary@hidden.invalid/x'", "password: 'tiny'", "url: 'postgres://hidden.invalid/db'"]) {
    const root = project(t, { 'index.html': '', 'db.js': "const c = { dialect: 'mysql', " + value + " }" })
    const r = run(root, 'preview', '--json')
    assert.equal(r.status, 1)
    assert.match(r.stderr, /已阻止上传/)
    assert.doesNotMatch(r.stderr + r.stdout, /dbCanary|tiny|hidden|:\/\//)
    assert.equal(JSON.parse(r.stderr).data.engines[0].name, 'MySQL')
  }
})

test('plan one Node SQLite file, omit independent test packages and protect the entire data directory', t => {
  const root = project(t, {
    'package.json': { scripts: { start: 'node server.js' } },
    'db.js': "const db = new DatabaseSync('data/orders.db')",
    'data/orders.db': 'local', 'data/files/orders.csv': 'canary',
    'tests/package.json': {}, 'tests/auth.js': "const password = 'fixtureCanary'"
  })
  const r = preview(root)
  assert.equal(r.data.sqlite_file, 'orders.db')
  assert.deepEqual(r.files, ['db.js', 'package.json'])
  assert.match(run(root, 'preview').stdout, /首次使用空库/)
  writeFileSync(join(root, 'db.js'), "const db = new DatabaseSync('data/one.db'); const db2 = new DatabaseSync('data/two.db')")
  assert.equal(preview(root).data.sqlite_file, undefined)
})

test('no volume inferred from a template, ambiguous configuration, unsafe path or static page', t => {
  const pkg = { scripts: { start: 'node server.js' } }
  for (const files of [
    { 'package.json': pkg, 'example.js': "new DatabaseSync('data/demo.db')" },
    { 'package.json': pkg, 'server.js': "new DatabaseSync('data/demo.db'); mysql.createPool({})" },
    { 'package.json': pkg, 'server.js': "new DatabaseSync('../data/demo.db')" },
    { 'package.json': pkg, 'server.js': "new DatabaseSync('data/sub/demo.db')" },
    { 'index.html': '', 'db.js': "new DatabaseSync('data/demo.db')" }
  ]) assert.equal(preview(project(t, files)).data.sqlite_file, undefined)
})

test('resolve literal Node data paths without mistaking a submodule or a template for the app root', t => {
  const pkg = { scripts: { start: 'node server.js' } }
  for (const [file, prefix, expected] of [
    ['server.js', '__dirname, ', 'demo.sqlite'],
    ['src/server.js', 'process.cwd(), ', 'demo.sqlite'],
    ['src/server.js', '__dirname, ', undefined],
    ['server.js', '', 'demo.sqlite']
  ]) {
    const root = project(t, { 'package.json': pkg, [file]: "new DatabaseSync(path.join(" + prefix + "'data', 'demo.sqlite'))" })
    assert.equal(preview(root).data.sqlite_file, expected)
  }
  const mixed = project(t, {
    'package.json': pkg, 'server.js': 'new DatabaseSync(process.env.DB_FILE)',
    'example.js': "const file = 'data/template.db'", 'data/template.db': 'local'
  })
  assert.equal(preview(mixed).data.sqlite_file, undefined)
})

test('select a managed database only from shipped Node code with a supported contract', t => {
  const pkg = { scripts: { start: 'node server.js' } }
  const mysql = "const mysql = require('mysql2/promise'); mysql.createPool({})"
  const pg = "import { Pool } from 'pg'; new Pool({})"
  for (const [src, expected] of [
    [pg + '; process.env.DATABASE_URL', 'postgresql'],
    [pg + '; const { PGHOST, PGDATABASE, PGUSER, PGPASSWORD } = process.env', 'postgresql'],
    [mysql + '; const { DB_HOST, DB_NAME, DB_USERNAME, DB_PASS } = process.env', 'mysql'],
    [mysql + '; process.env.MYSQL_URL', 'mysql'],
    [mysql + '; process.env.POSTGRES_URL', undefined],
    [mysql + '; process.env.DB_HOST', undefined],
    [pg + '; process.env.CUSTOM_URL', undefined],
    [pg + '; ' + mysql + '; process.env.DATABASE_URL', undefined],
    ["require('mysql2'); process.env.DATABASE_URL", undefined]
  ]) {
    const r = preview(project(t, { 'package.json': pkg, 'server.js': src, '.env.example': 'DATABASE_URL=mysql://example.invalid/db' }))
    assert.equal(r.data.database_engine, expected, src)
  }
  const mixed = project(t, { 'package.json': pkg, 'server.js': pg, '.env': 'DATABASE_URL=postgres://local.invalid', 'tests/test.js': 'process.env.DATABASE_URL' })
  assert.equal(preview(mixed).data.database_engine, undefined)
})

test('a risky Node README stays local and an explicit script dependency still blocks', t => {
  const root = project(t, { 'package.json': { scripts: { start: 'node index.js' } }, 'index.js': '', 'README.md': 'mysql://app:readmeCanary@example.invalid/app' })
  const r = preview(root)
  assert.deepEqual(r.files, ['index.js', 'package.json'])
  assert.doesNotMatch(JSON.stringify(r), /readmeCanary/)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { start: 'node index.js', build: 'cat README.md' } }))
  assert.throws(() => preview(root), /已阻止上传/)
})

test('Go plugin detects the root or a selected command without executing project code', t => {
  const mod = { 'go.mod': 'module example.invalid/app\n', 'go.sum': '' }
  const root = project(t, { ...mod, 'main.go': 'package main' })
  assert.equal(preview(root).runtime, 'go')
  assert.equal(JSON.parse(run(root, 'preview', '--runtime', 'go', '--json').stdout).runtime, 'go')
  const commands = { ...mod, 'cmd/api/main.go': '', 'cmd/gateway/main.go': '' }
  assert.throws(() => preview(project(t, commands)), /deploypop-go/)
  assert.equal(preview(project(t, { ...commands, 'deploypop-go.txt': 'cmd/api\r\n' })).runtime, 'go')
  for (const entry of ['../other', 'cmd/api;echo', 'cmd/bad', 'cmd/api\ncmd/gateway', '-o', '']) {
    assert.throws(() => preview(project(t, { ...commands, 'deploypop-go.txt': entry })), /deploypop-go/)
  }
  const mixed = project(t, { ...mod, 'main.go': '', 'package.json': { scripts: { start: 'exit 1' } } })
  assert.throws(() => preview(mixed), /Multiple runtime/)
  assert.equal(preview(mixed, 'node').runtime, 'node')
  assert.equal(preview(mixed, 'go').runtime, 'go')
  assert.throws(() => preview(project(t, { ...mod, 'main.go': '', 'sub/go.mod': '' })), /单个/)
})

test('Vite with a start script still needs a choice even without a build script', t => {
  const root = project(t, { 'package.json': { scripts: { start: 'vite' }, dependencies: { vite: '*' } } })
  assert.throws(() => preview(root), /Multiple runtime/)
  assert.equal(preview(root, 'node').runtime, 'node')
})
