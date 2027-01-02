import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { snapshot } from '../src/preview.js'
import { project } from '../src/projects.js'

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'dp-project-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'example')
  mkdirSync(root)
  const put = (name, bytes) => writeFileSync(join(root, name), bytes)
  put('index.html', 'first')
  const token = randomUUID() + '.' + 'a'.repeat(64)
  const me = { workspace_id: randomUUID(), user_id: randomUUID(), email: 'demo@example.invalid' }
  const io = {
    dir: join(base, 'state'), ask: async () => 'y', print() {},
    vault: { getPassword: () => JSON.stringify({ origin: 'http://127.0.0.1:8080', token }) },
    send: async (_, method, path) => {
      assert.equal(method, 'GET')
      assert.equal(path, 'me')
      return me
    }
  }
  return { root, put, io, me, token }
}

test('nested ignore files, mandatory exclusions and stable bytes across previews', t => {
  const { root, put } = fixture(t)
  mkdirSync(join(root, 'src'))
  put('.gitignore', '*.tmp\n!.env\n')
  put('src/.deploypopignore', 'private/*\n*.local\n!.env\n')
  put('src/.env', 'omitted')
  put('src/a.tmp', 'omitted')
  put('src/b.local', 'omitted')
  put('src/main.js', 'hello')
  const a = snapshot(root)
  assert.equal(a.digest, snapshot(root).digest)
  assert.deepEqual(Object.keys(unzipSync(a.zip)), ['index.html', 'src/main.js'])
  put('src/main.js', 'hello\nTOKEN=simulated_value_never_print')
  assert.throws(() => snapshot(root), e => e.message.includes('main.js":2') && !e.message.includes('simulated'))
})

test('runtime override disambiguates an existing project without running scripts', t => {
  const { root, put } = fixture(t)
  put('package.json', JSON.stringify({ dependencies: { vite: '*' }, scripts: { start: 'exit 1', build: 'exit 1' } }))
  assert.throws(() => snapshot(root), /runtime/)
  for (const name of ['static', 'node', 'vite']) assert.equal(snapshot(root, name).runtime, name)
})

test('cancellation and edits during confirmation leave no application or pending request', async t => {
  const { root, io, put } = fixture(t)
  io.ask = async () => ''
  await project(['deploy', root], io)
  io.ask = async () => { put('index.html', 'changed'); return '是' }
  await assert.rejects(project(['deploy', root], io), /发生变化/)
  assert.deepEqual(readdirSync(io.dir), [])
})

test('retry creation, reconcile lost PUT, update bound target, guard identity and unlink offline', async t => {
  const { root, io, put, me, token } = fixture(t)
  const a = { app_id: randomUUID(), name: 'example' }
  let release, bytes, puts = 0
  const keys = []
  const interrupted = () => Object.assign(Error('lost response'), { retryable: true })
  io.send = async (_, method, path, body, auth, key) => {
    assert.equal(auth, token)
    if (path === 'me') return me
    if (method === 'POST' && path === 'apps') {
      keys.push(key)
      if (keys.length === 1) throw interrupted()
      return a
    }
    if (path === 'apps/' + a.app_id) return a
    if (path === 'apps/' + a.app_id + '/releases') {
      assert.equal(body.replace_release_id, a.active_release_id)
      return release = { ...body, app_id: a.app_id, release_id: randomUUID(), ordinal: puts + 1, status: 'waiting_upload' }
    }
    if (path === 'releases/' + release.release_id) return release
    assert.equal(path, 'releases/' + release.release_id + '/source')
    assert.equal(method, 'PUT')
    bytes = Buffer.from(unzipSync(body)['index.html']).toString()
    puts++
    a.active_release_id = release.release_id
    a.active_status = release.status = 'queued'
    throw interrupted()
  }
  await project(['deploy', root], io)
  assert.equal(bytes, 'first')
  assert.ok(keys[0])
  assert.equal(keys[0], keys[1])
  put('index.html', 'second')
  await project(['deploy', root], io)
  assert.equal(bytes, 'second')
  assert.equal(keys.length, 2)
  assert.equal(puts, 2)
  const files = readdirSync(io.dir)
  assert.equal(files.length, 1)
  assert.ok(!readFileSync(join(io.dir, files[0]), 'utf8').includes(token))
  me.workspace_id = randomUUID()
  await assert.rejects(project(['deploy', root], io), /另一个账号/)
  io.send = () => assert.fail('unlink should be local')
  await project(['unlink', root], io)
  assert.deepEqual(readdirSync(io.dir), [])
})

test('reopening after lost polls follows the accepted release, even if it finished meanwhile', async t => {
  const { root, io, me } = fixture(t)
  const a = { app_id: randomUUID(), name: 'example' }
  let release, offline = true, registrations = 0, uploads = 0, approvals = 0
  io.ask = async () => { approvals++; return 'y' }
  io.wait = async () => {}
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps' || path === 'apps/' + a.app_id) return a
    if (path === 'apps/' + a.app_id + '/releases') {
      registrations++
      return release = { ...body, app_id: a.app_id, release_id: randomUUID(), ordinal: 1, status: 'waiting_upload' }
    }
    if (method === 'PUT') {
      uploads++
      a.active_release_id = a.latest_release_id = release.release_id
      release.status = a.active_status = 'queued'
      return { ...release, publisher_enabled: true }
    }
    assert.equal(path, 'releases/' + release.release_id)
    if (offline) throw Object.assign(Error('lost poll'), { retryable: true })
    return { ...release, publisher_enabled: true, status: 'verified', verified_release_id: release.release_id,
      image_digest: 'image', url: 'https://example.invalid' }
  }
  await assert.rejects(project(['deploy', root], io), /不需要重复上传/)
  const {spawnSync} = await import('node:child_process')
  const exited = spawnSync(process.execPath, ['-e', ''])
  writeFileSync(join(io.dir, readdirSync(io.dir)[0]) + '.lock', String(exited.pid))
  offline = false
  delete a.active_release_id
  a.verified_release_id = release.release_id
  await project(['deploy', root], io)
  assert.deepEqual([registrations, uploads, approvals], [1, 1, 1])
})

test('concurrent submission and poll timeout only follow one accepted version', async t => {
  const { root, io, me } = fixture(t)
  const app = { app_id: randomUUID() }
  let release, count = 0, puts = 0, approvals = 0
  const now = Date.now()
  let elapsed = 0
  t.mock.method(Date, 'now', () => now + elapsed)
  io.wait = async () => { elapsed += 15 * 60 * 1000 }
  io.ask = async () => { approvals++; return 'y' }
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps' || path === 'apps/' + app.app_id) return app
    if (method === 'POST') {
      count++
      return release = { ...body, app_id: app.app_id, release_id: randomUUID(), ordinal: 1,
        status: 'waiting_upload', publisher_enabled: true }
    }
    if (method === 'PUT') {
      puts++
      await assert.rejects(project(['deploy', root], io), /正在进行另一操作/)
      app.latest_release_id = app.active_release_id = release.release_id
      app.active_status = release.status = 'queued'
    } else assert.equal(path, 'releases/' + release.release_id)
    return release
  }
  for (let n = 0; n < 2; n++)
    await assert.rejects(project(['deploy', root], io), { checkStatus: true })
  assert.deepEqual([approvals, count, puts], [1, 1, 1])
})

test('the same ZIP linked to a new app cannot reuse an old receipt', async t => {
  const { root, io, me } = fixture(t)
  const first = randomUUID(), second = randomUUID(), targets = [], keys = new Set()
  io.send = async (_, method, path, body, token, key) => {
    if (path === 'me') return me
    if (path === 'apps') return { app_id: first }
    if (path === 'apps/' + second) return { app_id: second }
    assert.equal(method, 'POST')
    const app_id = path.split('/')[1]
    targets.push(app_id)
    keys.add(key)
    return { ...body, app_id, release_id: randomUUID(), status: 'queued' }
  }
  await project(['deploy', root], io)
  await project(['link', root, '--app', second], io)
  await project(['deploy', root], io)
  assert.deepEqual(targets, [first, second])
  assert.equal(keys.size, 2)
})

test('restart after a lost registration response reuses the persisted request key', async t => {
  const { root, io, me } = fixture(t)
  const app_id = randomUUID()
  const keys = []
  io.send = async (_, method, path, body, token, key) => {
    if (path === 'me') return me
    if (path === 'apps' || path === 'apps/' + app_id) return { app_id }
    keys.push(key)
    if (keys.length <= 2) throw Object.assign(Error('offline'), { retryable: true })
    return { ...body, app_id, release_id: randomUUID(), status: 'queued' }
  }
  await assert.rejects(project(['deploy', root], io), /offline/)
  await project(['deploy', root], io)
  assert.equal(keys.length, 3)
  assert.ok(keys[0])
  assert.equal(new Set(keys).size, 1)
})

for (const phase of ['built', 'failed']) {
  test('follow the accepted build through a lost poll to ' + phase, async t => {
    const { root, io, me } = fixture(t)
    const app_id = randomUUID()
    const release_id = randomUUID()
    const messages = []
    let polls = 0, uploads = 0, release
    io.print = value => messages.push(value)
    io.wait = async () => {}
    io.send = async (_, method, path, body) => {
      if (path === 'me') return me
      if (path === 'apps') return { app_id }
      if (method === 'POST') return release = { ...body, app_id, release_id, ordinal: 1, status: 'waiting_upload' }
      if (method === 'PUT') {
        uploads++
        return { ...release, status: 'queued', build_enabled: true }
      }
      assert.equal(path, 'releases/' + release_id)
      if (++polls <= 2) throw Object.assign(Error('offline'), { retryable: true })
      if (polls === 3) return { ...release, status: 'building' }
      return { ...release, status: phase, image_digest: phase === 'built' ? 'sha256:' + 'a'.repeat(64) : undefined,
        error_code: phase === 'failed' ? 'BUILD_FAILED' : undefined, cache_hits: 2, downloads: 1, build_ms: 312 }
    }
    const invocation = project(['deploy', root], io)
    if (phase === 'failed') await assert.rejects(invocation, /安装脚本/)
    else await invocation
    assert.equal(uploads, 1)
    assert.equal(polls, 4)
    assert.ok(messages.some(line => line.includes('状态查询中断')))
    assert.ok(messages.some(line => line.includes(phase === 'built' ? '镜像已交付' : 'BUILD_FAILED')))
    assert.ok(!messages.some(line => line.includes('已上线')))
  })
}

test('history and rollback use the binding, never read or upload local source', async t => {
  const { root, io, me, put } = fixture(t)
  put('package.json', '{broken')
  const app_id = randomUUID(), current = randomUUID(), release_id = randomUUID()
  const output = [], keys = []
  io.print = value => output.push(value)
  io.wait = async () => {}
  io.send = async (_, method, path, body, token, key) => {
    if (path === 'me') return me
    if (path === 'apps/' + app_id) return { app_id, name: 'app', verified_release_id: current }
    if (path === 'apps/' + app_id + '/releases') {
      assert.equal(method, 'GET')
      return [{ ordinal: 2, status: 'verified', current: true }, { ordinal: 1, status: 'verified' }]
    }
    const r = { app_id, release_id, ordinal: 3, restored_from: 1, publisher_enabled: true }
    if (path === 'apps/' + app_id + '/rollbacks') {
      assert.equal(method, 'POST')
      assert.deepEqual(body, { ordinal: 1, verified_release_id: current })
      keys.push(key)
      if (keys.length === 1) throw Object.assign(Error('lost'), { retryable: true })
      return { ...r, status: 'built' }
    }
    assert.equal(method, 'GET')
    assert.equal(path, 'releases/' + release_id)
    return { ...r, status: 'verified', verified_release_id: release_id, verified_ordinal: 3,
      image_digest: 'sha256:' + 'a'.repeat(64), url: 'https://site.invalid' }
  }
  await project(['link', root, '--app', app_id], io)
  await project(['history', root], io)
  await assert.rejects(project(['rollback', '0', root], io), /VERSION/)
  io.ask = async () => 'n'
  await project(['rollback', '1', root], io)
  assert.equal(keys.length, 0)
  io.ask = async () => 'y'
  await project(['rollback', 'v1', root], io)
  assert.ok(keys[0])
  assert.equal(keys[0], keys[1])
  assert.ok(output.some(line => line.includes('恢复来源 v1')))
  assert.ok(output.some(line => line.includes('访问地址 https://site.invalid')))
})

test('a different verified version cannot complete this deployment', async t => {
  const { root, io, me } = fixture(t)
  const app_id = randomUUID(), release_id = randomUUID()
  io.wait = async () => {}
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps') return { app_id }
    if (method === 'POST') return { ...body, app_id, release_id, publisher_enabled: true, status: 'built' }
    return { app_id, release_id, verified_release_id: randomUUID(), status: 'verified', url: 'https://site.invalid', image_digest: 'sha256:' + 'a'.repeat(64) }
  }
  await assert.rejects(project(['deploy', root], io), /不一致/)
})

test('status distinguishes a failed update from current health and logs use only the bound app', async t => {
  const { root, io, me } = fixture(t)
  const app = randomUUID(), current = randomUUID(), latest = randomUUID()
  const output = []
  io.print = s => output.push(s)
  let state = 'unknown'
  io.send = async (_, method, path) => {
    assert.equal(method, 'GET')
    if (path === 'me') return me
    if (path === 'apps/' + app) return { app_id: app, name: 'quote', latest_release_id: latest, verified_release_id: current }
    if (path === 'releases/' + latest) return { release_id: latest, ordinal: 5, status: 'failed', error_code: 'BUILD_FAILED',
      verified_release_id: current, verified_ordinal: 4, url: 'https://example.invalid' }
    if (path === 'apps/' + app + '/runtime') return { state, ordinal: 4, reason: 'PROCESS_EXIT_42',
      observed_at: state === 'running' ? new Date().toISOString() : undefined }
    assert.equal(path, 'apps/' + app + '/logs')
    return { state, ordinal: 1, reason: 'PROCESS_EXIT_42', recovered_at: '2026-01-01T12:00:00Z',
      logs_at: '2026-01-01T12:00:00Z', lines: ['hello\r\nworld\u202e'] }
  }
  await assert.rejects(project(['logs', root], io), /还没有绑定/)
  await project(['link', root, '--app', app], io)
  await project(['status', root], io)
  assert.ok(output.some(s => s.includes('v5 · 发布失败')))
  assert.ok(output.some(s => s.includes('最近验收通过 v4')))
  assert.ok(output.some(s => s.includes('运行状态 v4') && s.includes('无法确认在线状态')))
  assert.ok(output.some(s => s.includes('退出码 42')))
  state = 'running'
  await project(['status', root], io)
  assert.ok(output.some(s => s.includes('运行状态 v4 · 在线')))
  assert.ok(!output.some(s => s.includes('运行状态 v5') || s.includes('可分享')))
  await project(['logs', root], io)
  assert.ok(output.some(s => s.includes('恢复确认')))
  assert.equal(output.at(-1), '  │ helloworld')
})

test('check actual ZIP for custom upload paths, local data, SQL, WAL and extensionless SQLite', t => {
  const { root, put } = fixture(t)
  for (const dir of ['attachments', 'upload', 'media-inbox', 'private-files', 'app-data', 'assets']) {
    mkdirSync(join(root, dir))
    put(dir + '/item.txt', 'private')
  }
  put('assets/item.txt', 'public')
  put('.env.local', 'DB_PASSWORD=private\nUPLOAD_DIR=private-files')
  put('server.js', "const multer = require('multer')\nconst save = multer({dest:'media-inbox/'})\nconst DATA_DIR = './app-data'")
  put('prod.sqlite-wal', 'private')
  put('store', 'SQLite format 3\0private')
  put('store-wal', 'private')
  put('init.sql', 'private')
  const snap = snapshot(root)
  assert.deepEqual(Object.keys(unzipSync(snap.zip)), ['assets/item.txt', 'index.html', 'server.js'])
  assert.equal(snap.data.engines[0].name, 'SQLite')
  assert.equal(snap.data.status, 'candidate')
  assert.equal(snap.data.storage.some(s => s.path === 'media-inbox'), true)
  assert.doesNotMatch(JSON.stringify(snap.data), /private/)
})

test('deploy explains a choice before a single confirmation and cancels without creating an app', async t => {
  const { root, put, io } = fixture(t)
  put('db.js', "const options = [{ dialect: 'postgres' }, { dialect: 'mysql' }]")
  const messages = []
  io.print = line => messages.push(line)
  let prompts = 0
  io.ask = async question => {
    prompts++
    assert.match(question, /歧义/)
    assert.match(messages.join(' '), /PostgreSQL.*MySQL.*不会自动建库/)
    return ''
  }
  await project(['deploy', root], io)
  assert.equal(prompts, 1)
  assert.deepEqual(readdirSync(io.dir), [])
})

test('a local database type change during confirmation invalidates even an unchanged ZIP', async t => {
  const { root, put, io } = fixture(t)
  put('.env', 'DB_CONNECTION=mysql')
  io.ask = async () => { put('.env', 'DB_CONNECTION=sqlite'); return 'y' }
  await assert.rejects(project(['deploy', root], io), /发生变化/)
  assert.deepEqual(readdirSync(io.dir), [])
})

test('a blocked deployment shows local data hints before any authentication or network call', async t => {
  const { root, put, io } = fixture(t)
  put('config.js', "const url = 'postgresql://hidden.invalid/app'")
  const lines = []
  io.print = line => lines.push(line)
  io.send = io.ask = () => assert.fail('no network or confirmation')
  await assert.rejects(project(['deploy', root], io), /已阻止上传/)
  assert.match(lines.join(' '), /PostgreSQL/)
  assert.doesNotMatch(lines.join(' '), /hidden|:\/\//)
})

test('confirmed deploy keeps the analysis local and sends only the existing release contract', async t => {
  const { root, io, me, put } = fixture(t)
  put('.env', 'DATABASE_URL=postgres://local.invalid/redacted')
  put('app.db', 'localCanary')
  const app_id = randomUUID()
  let release, prompts = 0, uploads = 0
  io.ask = async () => { prompts++; return 'y' }
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps') {
      assert.deepEqual(Object.keys(body), ['name'])
      return { app_id }
    }
    if (path === 'apps/' + app_id + '/releases') {
      assert.deepEqual(Object.keys(body).sort(), ['replace_release_id', 'runtime', 'size_bytes', 'source_sha256'])
      return release = { ...body, app_id, release_id: randomUUID(), ordinal: 1, status: 'waiting_upload' }
    }
    assert.equal(method, 'PUT')
    assert.deepEqual(Object.keys(unzipSync(body)), ['index.html'])
    uploads++
    return { ...release, status: 'queued' }
  }
  await project(['deploy', root], io)
  assert.equal(prompts, 1)
  assert.equal(uploads, 1)
  for (const name of readdirSync(io.dir))
    assert.doesNotMatch(readFileSync(join(io.dir, name), 'utf8'), /DATABASE_URL|localCanary|local\.invalid|PostgreSQL/)
})

test('one confirmation sends just the SQLite basename, verifies the receipt and rejects a changed binding', async t => {
  const { root, io, me, put } = fixture(t)
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "new DatabaseSync('data/notes.db')")
  put('.env', 'DATA_DIR=localCanary')
  put('notes.db-wal', 'testCanary')
  const app_id = randomUUID()
  let prompts = 0, attempts = 0, uploads = 0, release
  io.ask = async () => { prompts++; return 'y' }
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps') return { app_id }
    if (path === 'apps/' + app_id) return { app_id, sqlite_file: 'notes.db' }
    if (path === 'apps/' + app_id + '/releases') {
      assert.equal(body.sqlite_file, 'notes.db')
      assert.doesNotMatch(JSON.stringify(body), /Canary|\/|DATA_DIR|mount|volume/)
      release = { ...body, app_id, release_id: randomUUID(), ordinal: 1, status: 'waiting_upload' }
      if (++attempts === 1) return { ...release, sqlite_file: undefined }
      return release
    }
    assert.equal(method, 'PUT')
    assert.deepEqual(Object.keys(unzipSync(body)), ['db.js', 'index.html', 'package.json'])
    uploads++
    return { ...release, status: 'queued' }
  }
  await assert.rejects(project(['deploy', root], io), /未确认数据绑定/)
  assert.equal(uploads, 0)
  await project(['deploy', root], io)
  assert.equal(uploads, 1)
  assert.equal(prompts, 2)
  put('db.js', "new DatabaseSync('data/different.db')")
  await assert.rejects(project(['deploy', root], io), /已有数据绑定/)
  assert.equal(prompts, 2)
})

test('managed release sends only the engine, verifies receipt before upload and preserves binding', async t => {
  const { root, io, me, put } = fixture(t)
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "const { Pool } = require('pg'); new Pool({connectionString: process.env.DATABASE_URL})")
  put('.env', 'DATABASE_URL=postgres://local.invalid/privateCanary')
  const app_id = randomUUID()
  let attempts = 0, uploads = 0, release
  io.ask = async () => 'y'
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps') return { app_id }
    if (path === 'apps/' + app_id) return { app_id, database_engine: 'postgresql' }
    if (path === 'apps/' + app_id + '/releases') {
      assert.equal(body.database_engine, 'postgresql')
      assert.doesNotMatch(JSON.stringify(body), /DATABASE_URL|privateCanary|local\.invalid|password|sqlite/)
      release = { ...body, app_id, release_id: randomUUID(), ordinal: 1, status: 'waiting_upload' }
      if (++attempts === 1) return { ...release, database_engine: undefined }
      return release
    }
    assert.equal(method, 'PUT')
    assert.deepEqual(Object.keys(unzipSync(body)), ['db.js', 'index.html', 'package.json'])
    uploads++
    return { ...release, status: 'queued' }
  }
  await assert.rejects(project(['deploy', root], io), /未确认数据绑定/)
  assert.equal(uploads, 0)
  await project(['deploy', root], io)
  assert.equal(uploads, 1)
  put('db.js', 'console.log(1)')
  await assert.rejects(project(['deploy', root], io), /已有业务库/)
})

test('first deployment separates SQLite snapshot and attachments from build inputs, then reuses binding', async t => {
  const { spawnSync } = await import('node:child_process')
  const { root, io, me, put } = fixture(t)
  mkdirSync(join(root, 'data/files'), { recursive: true })
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "new DatabaseSync('data/notes.db')")
  const seed = spawnSync('sqlite3', ['-init', '/dev/null', join(root, 'data/notes.db'),
    "CREATE TABLE notes(id INTEGER); INSERT INTO notes VALUES(321);"])
  if (seed.error?.code === 'ENOENT') return t.skip('sqlite3 unavailable')
  assert.equal(seed.status, 0)
  put('data/files/报告.png', Buffer.from([0, 8, 255]))
  const app_id = randomUUID()
  let release, confirmations = 0, imports = 0, sources = 0
  io.ask = async () => { confirmations++; return 'y' }
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps') return { app_id }
    if (path === 'apps/' + app_id) return { app_id, sqlite_file: 'notes.db' }
    if (path.endsWith('/releases')) {
      assert.equal(!!body.migration_sha256, !sources)
      return release = { ...body, publisher_enabled: true, release_id: randomUUID(), app_id, status: 'waiting_upload' }
    }
    if (method === 'GET' && path === 'releases/' + release.release_id) return { ...release, migration_received: true }
    assert.equal(method, 'PUT')
    if (path.endsWith('/migration')) {
      const packet = JSON.parse(body)
      assert.equal(packet.files[0].path, 'data/files/报告.png')
      assert.equal(packet.files[0].bytes, 'AAj/')
      assert.equal(Buffer.from(packet.database, 'base64').subarray(0, 6).toString(), 'SQLite')
      imports++
      throw Object.assign(Error('lost migration receipt'), { retryable: true })
    }
    assert.equal(imports, 1)
    assert.deepEqual(Object.keys(unzipSync(body)), ['db.js', 'index.html', 'package.json'])
    sources++
    return { ...release, publisher_enabled: false, status: 'queued' }
  }
  await project(['deploy', root], io)
  put('data/notes.db', 'different and invalid')
  await project(['deploy', root], io)
  assert.equal(confirmations, 3)
  assert.equal(sources, 2)
})

test('migration refuses links, hidden data and ignored attachments, and cancellation sends nothing', async t => {
  const { symlinkSync, unlinkSync } = await import('node:fs')
  const { root, io, put } = fixture(t)
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "new DatabaseSync('data/notes.db')")
  mkdirSync(join(root, 'uploads'))
  mkdirSync(join(root, 'data'))
  put('data/notes.db', 'private')
  io.ask = async () => 'n'
  await project(['deploy', root], io)
  io.ask = async () => 'y'
  symlinkSync('../db.js', join(root, 'uploads/link'))
  await assert.rejects(project(['deploy', root], io), /无法安全/)
  unlinkSync(join(root, 'uploads/link'))
  put('uploads/.env', 'omitted')
  await assert.rejects(project(['deploy', root], io), /无法安全/)
  unlinkSync(join(root, 'uploads/.env'))
  put('uploads/local.txt', 'ignored')
  put('.deploypopignore', 'uploads/local.txt')
  await assert.rejects(project(['deploy', root], io), /无法安全/)
})

test('PostgreSQL migration prompts only for local dotenv, excludes media and never exposes credentials', async t => {
  const { root, io, put } = fixture(t)
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "const {Pool} = require('pg'); new Pool({ connectionString:process.env.DATABASE_URL })")
  mkdirSync(join(root, 'media'))
  put('media/a.jpg', 'fixtureBytes')
  const log = []
  io.print = s => log.push(s)
  io.ask = async s => { log.push(s); return 'n' }
  const mock = ['DB_HOST=localhost', 'DB_USER=demo', 'DB_NAME=db', 'DB_PASSWORD=canary'].join('\n')
  put('.env.example', mock)
  await project(['deploy', root], io)
  assert.doesNotMatch(log.join(' '), /迁移快照|canary|fixtureBytes/)
  put('.env', mock)
  await project(['deploy', root], io)
  assert.match(log.join(' '), /迁移快照/)
  assert.doesNotMatch(log.join(' '), /canary|fixtureBytes/)
  assert.ok(!snapshot(root).files.includes('media/a.jpg'))
  put('start.js', 'db.sync({force: true})')
  await assert.rejects(project(['deploy', root], io), /清空数据/)
})

test('logical digest is sensitive to row, table and sequence, independent of order', async () => {
  const { rowsDigest } = await import('../src/migration.js')
  const input = 'COPY public.t (id) FROM stdin;\n1\n2\n\\.\nSELECT pg_catalog.setval(1,2,true);'
  const base = rowsDigest(input, true)
  assert.equal(base, rowsDigest(input.replace('1\n2', '2\n1'), true))
  for (const changed of [input.replace('public.t', 'public.u'), input.replace('1\n2', '1\n1'), input.replace('2,true', '3,true')])
    assert.notEqual(base, rowsDigest(changed, true))
  assert.throws(() => rowsDigest('SQL', false))
})

test('--empty never snapshots old data or resets an existing volume', async t => {
  const { root, io, put, me } = fixture(t)
  mkdirSync(join(root, 'data'))
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "new DatabaseSync('data/notes.db')")
  put('data/notes.db', 'invalid')
  const app_id = randomUUID()
  let release
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps') return { app_id }
    if (path === 'apps/' + app_id) return { app_id, sqlite_file: 'notes.db' }
    if (path.endsWith('/releases')) {
      assert.equal(body.migration_sha256, undefined)
      return release = { ...body, release_id: randomUUID(), app_id, status: 'waiting_upload' }
    }
    assert.ok(path.endsWith('/source'))
    return { ...release, status: 'queued' }
  }
  await project(['deploy', root, '--empty'], io)
  await assert.rejects(project(['deploy', root, '--empty'], io), /已有绑定/)
})

test('old servers and mismatched migration receipts cannot trigger a source upload', async t => {
  const { spawnSync } = await import('node:child_process')
  const { root, io, put, me } = fixture(t)
  mkdirSync(join(root, 'data'))
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "new DatabaseSync('data/notes.db')")
  const seed = spawnSync('sqlite3', ['-init', '/dev/null', join(root, 'data/notes.db'), 'CREATE TABLE notes(id INTEGER);'])
  if (seed.error?.code === 'ENOENT') return t.skip('sqlite3 unavailable')
  assert.equal(seed.status, 0)
  const app_id = randomUUID()
  let release, requests = 0, migrations = 0
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps' || path === 'apps/' + app_id) return { app_id }
    if (path.endsWith('/releases')) {
      release = { ...body, publisher_enabled: true, release_id: randomUUID(), app_id, status: 'waiting_upload' }
      return ++requests === 1 ? { ...release, migration_sha256: undefined } : release
    }
    assert.ok(path.endsWith('/migration'))
    migrations++
    return { ...release, migration_received: true, app_id: randomUUID() }
  }
  await assert.rejects(project(['deploy', root], io), /未确认迁移/)
  assert.equal(migrations, 0)
  await assert.rejects(project(['deploy', root], io), /回执不一致/)
  assert.equal(migrations, 1)
})

test('managed deploy warns before confirmation and does not create an app on cancellation', async t => {
  const { root, io, token } = fixture(t)
  io.vault.getPassword = () => JSON.stringify({ origin: 'https://api.deploypop.com', token })
  const lines = []
  io.print = line => lines.push(line)
  io.ask = async () => {
    assert.ok(lines.some(line => line.includes('任何人都能访问')))
    return 'n'
  }
  await project(['deploy', root], io)
  assert.ok(lines.at(-1).includes('未上传'))
})

test('one deploy handles self-registration, public verification and session reuse', async t => {
  const { root, io, me, token } = fixture(t)
  me.app_quota = { static: 0, static_limit: 10, backend: 0, backend_limit: 1, apps: 0, app_limit: 11 }
  let entry, emails = 0, uploads = 0, checks = 0
  const prompts = [], output = []
  const app = randomUUID(), challenge = randomUUID()
  const url = 'https://' + app + '.apps.deploypop.com'
  let release
  io.vault = { getPassword: () => entry, setPassword: value => { entry = value } }
  io.print = line => output.push(line)
  io.ask = async (question, hidden) => {
    prompts.push(question)
    if (question.startsWith('邮箱')) return me.email
    if (question.includes('验证码')) { assert.equal(hidden, true); return '00112233' }
    return 'y'
  }
  io.send = async (origin, method, path, body, bearer) => {
    assert.equal(origin, 'https://api.deploypop.com')
    if (path === 'auth/challenges') { emails++; return { challenge_id: challenge } }
    if (path === 'auth/sessions') return { ...me, token }
    assert.equal(bearer, token)
    if (path === 'me') return me
    if (path === 'apps') assert.equal(body.runtime, 'static')
    if (path.startsWith('apps') && !path.endsWith('/releases')) return { app_id: app, name: 'demo' }
    if (path.endsWith('/releases')) {
      release = { app_id: app, release_id: randomUUID(), publisher_enabled: true,
        source_sha256: body.source_sha256, status: 'waiting_upload' }
      return release
    }
    assert.equal(method, 'PUT')
    uploads++
    return { ...release, verified_release_id: release.release_id, image_digest: 'image', url,
      verified_ordinal: uploads, ordinal: uploads, status: 'verified' }
  }
  io.auditSite = async () => ({ status: "pass", issues: [], views: [{width:1440},{width:390}] })
  io.getPublic = async address => {
    checks++
    assert.equal(address, url)
    return new Response(null, { headers: { 'X-Deploypop-Release': release.release_id, 'X-Deploypop-Image': 'image' } })
  }
  await project(['deploy', root], io)
  await project(['deploy', root], io)
  assert.deepEqual([emails, uploads, checks], [1, 2, 4])
  assert.equal(prompts.length, 4)
  assert.match(output.join(''), /首次验证邮箱即免费注册/)
  assert.doesNotMatch(output.join(''), /受邀|获邀/)
  assert.equal(output.filter(line => line === '可分享 ' + url).length, 2)
  assert.ok(!output.join('').includes('00112233'))
})

test('free quota stops new apps before confirmation and permits updates at capacity', async t => {
  const { root, io, me, put } = fixture(t)
  const lines = []
  io.print = line => lines.push(line)
  io.ask = async () => assert.fail('no upload confirmation when full')
  me.app_quota = { static: 10, static_limit: 10, backend: 1, backend_limit: 1, apps: 11, app_limit: 11 }
  await assert.rejects(project(['deploy', root], io), /静态应用名额已满/)
  assert.ok(lines.some(line => line.includes('10/10') && line.includes('1/1')))
  put('package.json', JSON.stringify({ scripts: { start: 'node server.js' } }))
  put('server.js', 'console.log("ready")')
  await assert.rejects(project(['deploy', root, '--runtime', 'node'], io), /后端应用名额已满/)
  const app_id = randomUUID()
  io.ask = async () => 'y'
  let registered = 0
  io.send = async (_, method, path, body) => {
    if (path === 'me') return me
    if (path === 'apps/' + app_id) return { app_id, name: 'existing' }
    assert.equal(path, 'apps/' + app_id + '/releases')
    registered++
    return { ...body, app_id, release_id: randomUUID(), status: 'queued' }
  }
  await project(['link', root, '--app', app_id], io)
  await project(['deploy', root, '--runtime', 'node'], io)
  assert.equal(registered, 1)
})

test('Go uses the backend quota even when static slots are available', async t => {
  const { root, io, me, put } = fixture(t)
  put('go.mod', 'module example.invalid/demo\n')
  put('main.go', 'package main\nfunc main() {}')
  me.app_quota = { static: 0, static_limit: 10, backend: 1, backend_limit: 1, apps: 1, app_limit: 11 }
  io.ask = async () => assert.fail('no confirmation when the backend slot is full')
  await assert.rejects(project(['deploy', root, '--runtime', 'go'], io), /后端应用名额已满/)
})

test('last app creation receipt is recovered even if the next login sees all IDs used', async t => {
  const { root, io, me } = fixture(t)
  const app_id = randomUUID()
  me.app_quota = { static: 9, static_limit: 10, backend: 1, backend_limit: 1, apps: 10, app_limit: 11 }
  const keys = []
  io.send = async (_, method, path, body, token, key) => {
    if (path === 'me') return me
    if (path === 'apps') {
      keys.push(key)
      if (keys.length === 1) {
        me.app_quota.apps = 11
        throw Error('lost')
      }
      return { app_id }
    }
    assert.equal(path, 'apps/' + app_id + '/releases')
    return { ...body, app_id, release_id: randomUUID(), status: 'queued' }
  }
  await assert.rejects(project(['deploy', root], io), /lost/)
  await project(['deploy', root], io)
  assert.equal(keys.length, 2)
  assert.equal(keys[0], keys[1])
})

test('Go status explains real zero counts without inferring missing modules from absent counters', async t => {
  const { root, io, me } = fixture(t)
  const app = randomUUID(), release = randomUUID()
  const output = []
  const result = { release_id: release, ordinal: 2, runtime: 'go', status: 'failed', error_code: 'BUILD_FAILED' }
  io.print = line => output.push(line)
  io.send = async (_, method, path) => {
    assert.equal(method, 'GET')
    if (path === 'me') return me
    if (path === 'apps/' + app) return { app_id: app, name: 'example', latest_release_id: release }
    assert.equal(path, 'releases/' + release)
    return result
  }
  await project(['link', root, '--app', app], io)
  for (const [downloads, cache_hits, hint] of [[0, 0, true], [1, 0, false], [0, 1, false], [undefined, undefined, false]]) {
    output.length = 0
    Object.assign(result, { downloads, cache_hits })
    await project(['status', root], io)
    assert.match(output.join(' '), /Go 构建失败.*CGO_ENABLED=0/)
    assert.equal(output.some(line => line.includes('模块代理')), hint)
  }
})

test('0.6.0 last-only binding resumes the old release without another confirmation, install or upload',async t=>{
  const {root,io,me}=fixture(t)
  const id=randomUUID(),app=randomUUID()
  const a={app_id:app,name:'site',latest_release_id:id,active_release_id:id,active_status:'queued'}
  const v={app_id:app,release_id:id,status:'queued',source_sha256:snapshot(root).digest,runtime:'static'}
  io.send=async(_,method,path)=>{
    assert.equal(method,'GET')
    if(path==='me')return me
    if(path==='apps/'+app)return a
    if(path==='releases/'+id)return v
    assert.fail(path)
  }
  io.ask=async()=> 'y'
  await project(['link',root,'--app',app],io)
  const file=join(io.dir,readdirSync(io.dir)[0])
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file)),last:id}))
  io.ask=io.selectNative=async()=>assert.fail('must only poll')
  await project(['deploy',root],io)
  assert.equal(JSON.parse(readFileSync(file)).tracking.id,id)
})

test('a native handoff that stops before receipt never switches to a JS PUT',async t=>{
  const {root,io,me}=fixture(t)
  const app=randomUUID(),id=randomUUID()
  let v,attempts=0,approvals=0
  io.ask=async()=>{approvals++;return 'y'}
  io.selectNative=async()=>{attempts++;return {version:'0.7.0',bin:join(root,'missing')}}
  io.send=async(_,method,path,body)=>{
    if(path==='me')return me
    if(path==='publish-capabilities')return {rules_version:1,plugins:{static:'rev'},transports:['zip']}
    if(path==='apps'||path==='apps/'+app)return {app_id:app,name:'site',latest_release_id:v?.release_id}
    if(path==='apps/'+app+'/releases')return v={...body,app_id:app,release_id:id,status:'waiting_upload'}
    if(path==='releases/'+id)return v
    assert.fail('replayed '+method+' '+path)
  }
  for(let i=0;i<2;i++)await assert.rejects(project(['deploy',root],io),err=>err.checkStatus)
  assert.deepEqual([attempts,approvals],[1,1])
})

test('only explicit hosted pilot treats a missing capability route as legacy', async t=>{
  const prev=process.env.DEPLOYPOP_NATIVE_CHANNEL
  t.after(()=>{if(prev===undefined)delete process.env.DEPLOYPOP_NATIVE_CHANNEL
    else process.env.DEPLOYPOP_NATIVE_CHANNEL=prev})
  for (const [channel,origin,status,expected] of [
    ['pilot','https://api.deploypop.com',404,1],['stable','https://api.deploypop.com',404,0],
    ['pilot','https://api.deploypop.com',503,0],['pilot','http://127.0.0.1:8080',404,0]
  ]) {
    process.env.DEPLOYPOP_NATIVE_CHANNEL=channel
    const {root,io,me}=fixture(t)
    const saved=JSON.parse(io.vault.getPassword())
    io.vault.getPassword=()=>JSON.stringify({...saved,origin})
    let calls=0
    io.selectNative=async()=>{calls++;return null}
    io.send=async(_,method,path)=>{
      if(path==='me')return me
      if(path==='publish-capabilities')throw Object.assign(Error('unsupported'),{status})
      if(path==='apps')throw Error('stop before registration')
      assert.fail(path)
    }
    await assert.rejects(project(['deploy',root],io),/stop before registration/)
    assert.equal(calls,expected)
  }
})
