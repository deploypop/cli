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
