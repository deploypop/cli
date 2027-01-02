import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { unzipSync } from 'fflate'
import { managed } from '../src/auth.js'
import { runAgent } from '../src/agent.js'

function setup(t, login = false) {
  const base = mkdtempSync(join(tmpdir(), 'dp-agent-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'new site')
  mkdirSync(root)
  const put = (path, text) => writeFileSync(join(root, path), text)
  put('index.html', '<h1>Hi</h1>')
  put('.env', 'DUMMY=1')
  const token = randomUUID() + '.' + 'a'.repeat(64)
  const me = { user_id: randomUUID(), workspace_id: randomUUID(), email: 'reader@example.invalid' }
  const app_id = randomUUID(), release_id = randomUUID()
  let saved = login ? undefined : JSON.stringify({ origin: managed, token })
  const release = { app_id, release_id, publisher_enabled: true, ordinal: 1, status: 'waiting_upload' }
  const calls = []
  let browserTask, handler
  const io = {
    auditSite: async () => ({ status: 'pass', issues: [], views: [{ width: 1440 }, { width: 390 }] }),
    timeout: 2000, dir: join(base, 'bindings'), wait: async () => {},
    vault: { getPassword: () => saved, setPassword: x => { saved = x } },
    open(url) {
      const { origin, hash } = new URL(url)
      const post = (body, headers) => fetch(origin + '/step', {
        method: 'POST', headers: { origin, 'x-deploypop': hash.slice(1), 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body)
      })
      browserTask = (async () => {
        for (let n = 0; n < 300; n++) {
          const state = await (await post({})).json()
          if (state.kind === 'done') return state.result
          if (state.kind !== 'busy') await handler(state, post)
          await delay(10)
        }
        throw Error('browser timed out')
      })()
      browserTask.catch(() => {})
    },
    async send(origin, method, path, data, auth) {
      assert.equal(origin, managed)
      calls.push(path)
      if (path === 'auth/challenges') return { challenge_id: randomUUID() }
      if (path === 'auth/sessions') {
        assert.equal(data.code, '87654321')
        return { ...me, token }
      }
      assert.equal(auth, token)
      if (path === 'runtime-config') return {runtime_import:true}
      if (path === 'me') return me
      if (path === 'apps') return { app_id }
      if (path === 'apps/' + app_id + '/releases') return { ...release, source_sha256: data.source_sha256 }
      if (path === 'releases/' + release_id + '/source') {
        assert.equal(method, 'PUT')
        assert.ok(!('.env' in unzipSync(data)))
        const { createHash } = await import('node:crypto')
        return { ...release, status: 'verified', verified_release_id: release_id, image_digest: 'image',
          url: 'https://' + app_id + '.apps.deploypop.com', source_sha256: createHash('sha256').update(data).digest('hex') }
      }
      assert.fail(path)
    },
    getPublic: async () => new Response('', { headers: { 'x-deploypop-release': release_id, 'x-deploypop-image': 'image' } })
  }
  async function run(handle, args = []) {
    handler = handle
    const result = await runAgent([root, ...args], io)
    if (browserTask) assert.deepEqual(await browserTask, JSON.parse(JSON.stringify(result)))
    assert.ok(!JSON.stringify(result).includes(token))
    assert.ok(!JSON.stringify(result).includes(me.email))
    return result
  }
  return { root, run, calls, put, io, app_id }
}

test('uncertain source receipt permits status checks but no second PUT', async t => {
  const { run, io, calls } = setup(t)
  const original = io.send
  let release, polls = 0
  io.send = async (...args) => {
    if (args[1] === 'GET' && args[2] === 'releases/' + release?.release_id) {
      polls++
      return release
    }
    const result = await original(...args)
    if (args[2].endsWith('/releases')) release = result
    if (args[1] === 'PUT') throw Object.assign(Error('timeout'), { retryable: true })
    return result
  }
  const result = await run(({id}, post) => post({id, value: 'publish'}))
  assert.equal(result.status, 'unverified')
  assert.equal(result.next_action, 'status')
  assert.equal(result.version, 1)
  assert.equal(result.phase, 'uploading')
  assert.equal(polls, 3)
  assert.equal(calls.filter(p => p.endsWith('/source')).length, 1)
})

for (const status of ['cancelled', 'expired']) {
  test('terminal upload result stops the agent: ' + status, async t => {
    const { run, io, calls } = setup(t)
    const original = io.send
    io.send = async (...args) => {
      const r = await original(...args)
      return args[1] === 'PUT' ? { ...r, status, verified_release_id: undefined, url: undefined } : r
    }
    const result = await run(({id}, post) => post({id, value: 'publish'}))
    assert.equal(result.status, status)
    assert.match(result.message, status === 'cancelled' ? /已取消/ : /已过期/)
    assert.equal(calls.filter(p => p.endsWith('/source')).length, 1)
    assert.equal(result.url, undefined)
  })
}

test('new project: browser sign-in, no publication before explicit approval, verified output only', async t => {
  const { run, calls, app_id } = setup(t, true)
  const kinds = []
  const result = await run(async (state, post) => {
    const { id, kind } = state
    kinds.push(kind)
    assert.ok(!JSON.stringify(state).includes('87654321'))
    if (kind === 'publish') {
      assert.equal(state.review.count, 1)
      assert.equal(state.review.runtime, 'static')
      assert.deepEqual(calls, ['auth/challenges', 'auth/sessions'])
      assert.equal((await post({ id, value: 'y' })).status, 400)
      assert.equal((await post({ id, value: 'publish' }, { origin: 'https://example.invalid' })).status, 403)
      assert.equal((await post({}, { 'x-deploypop': 'invalid' })).status, 403)
      assert.equal((await post({ id: id - 1, value: 'publish' })).status, 409)
    }
    const answer = { id, value: { email: 'reader@example.invalid', code: '87654321', publish: 'publish' }[kind] }
    assert.equal((await post(answer)).status, 200)
    assert.equal((await post(answer)).status, 409)
  })
  assert.deepEqual(kinds, ['email','code','publish'])
  assert.deepEqual(result, { status: 'verified', audit: { status: 'pass', issues: [], views: [{ width: 1440 }, { width: 390 }] }, version: 1, url: 'https://' + app_id + '.apps.deploypop.com' })
})

test('Go agent confirms the runtime and requests a backend release without storage', async t => {
  const { run, calls, put, io, app_id } = setup(t)
  put('go.mod', 'module example.invalid/demo\n')
  put('main.go', 'package main\nfunc main() {}')
  const send = io.send
  io.send = async (origin, method, path, data, auth) => {
    if (path === 'apps' || path === 'apps/' + app_id + '/releases') {
      assert.equal(data.runtime, 'go')
      assert.equal(data.sqlite_file, undefined)
      assert.equal(data.database_engine, undefined)
    }
    if (method === 'PUT') assert.ok(unzipSync(data)['main.go'])
    const response = await send(origin, method, path, data, auth)
    if (path === 'me') response.app_quota = { static: 10, static_limit: 10, backend: 0, backend_limit: 1, apps: 10, app_limit: 11 }
    return response
  }
  const result = await run(async ({ id, kind, review }, post) => {
    assert.equal(kind, 'publish')
    assert.equal(review.runtime, 'go')
    assert.deepEqual(calls, ['me'])
    await post({ id, value: 'publish' })
  }, ['--runtime', 'go'])
  assert.equal(result.status, 'verified')
  assert.deepEqual(calls.slice(0, 3), ['me', 'apps', 'apps/' + app_id + '/releases'])
})

for (const mode of ['cancel', 'change', 'expire', 'wrong version']) {
  test('agent handles ' + mode + ' without false success', async t => {
    const { run, put, io, calls } = setup(t)
    if (mode === 'expire') io.timeout = 90
    if (mode === 'wrong version') io.getPublic = async () => new Response('old')
    const result = await run(async ({ id, kind }, post) => {
      assert.equal(kind, 'publish')
      if (mode === 'expire') return
      if (mode === 'change') put('index.html', 'changed')
      await post({ id, value: mode === 'cancel' ? null : 'publish' })
    })
    assert.equal(result.status, ({ cancel: 'cancelled', expire: 'expired' })[mode] ?? 'failed')
    assert.equal(result.url, undefined)
    if (mode !== 'wrong version') assert.deepEqual(calls, ['me'])
    else assert.match(result.message, /HTTPS/)
  })
}

test('agent blocks unsafe overrides and credential-bearing files before sign-in', async t => {
  const { run, calls, put } = setup(t)
  for (const flag of ['--api', '--local', '--empty', '--yes', '--runtime'])
    assert.equal((await run(null, [flag])).status, 'failed')
  put('app.js', 'const password = "synthetic_example"')
  assert.equal((await run()).status, 'preview_failed')
  assert.deepEqual(calls, [])
})

test('first database import never prompts for browser approval or sends data', async t => {
  const { root, put, run, calls } = setup(t)
  mkdirSync(join(root, 'data'))
  put('package.json', JSON.stringify({ scripts: { start: 'node db.js' } }))
  put('db.js', "new DatabaseSync('data/notes.db')")
  put('data/notes.db', 'SQLite format 3\0fixture')
  const result = await run()
  assert.equal(result.status, 'failed')
  assert.match(result.message, /迁移/)
  assert.deepEqual(calls, ['me'])
})

test('private sessions, blocked browser and failed sign-in never send a project', async t => {
  const { io, run, calls } = setup(t)
  const saved = io.vault.getPassword()
  io.vault.getPassword = () => saved.replace(managed, 'https://private.example.invalid')
  assert.match((await run()).message, /其他服务/)
  io.vault.getPassword = () => null
  io.open = async () => { throw Error('launch failed') }
  assert.match((await run()).message, /浏览器/)
  assert.deepEqual(calls, [])
})

test('invitation rejection is reported without exposing email', async t => {
  const { io, run } = setup(t, true)
  io.send = async () => { throw Object.assign(Error('reader@example.invalid'), { status: 401 }) }
  const result = await run(async ({ id }, post) => { await post({ id, value: 'reader@example.invalid' }) })
  assert.equal(result.httpStatus, 401)
  assert.equal(result.status, 'failed')
})

for (const status of ['issues','incomplete','changed']) {
  test('agent never reports a clean share after a browser result of ' + status, async t => {
    const { run, io } = setup(t)
    io.auditSite = async () => ({status,views:[],issues:[{code:'blank',width:390}]})
    const result = await run(async ({ id }, post) => { await post({ id, value:'publish' }) })
    if(status==='changed'){
      assert.equal(result.status,'failed')
      assert.equal(result.url,undefined)
    }else{
      assert.equal(result.status,'needs_review')
      assert.equal(result.url,undefined)
      assert.equal(result.version,undefined)
      assert.match(result.message,/status/)
      assert.match(result.repair,/390px/)
      assert.equal(result.audit.status,status)
    }
  })
}

test('Go failures keep the server code and avoid npm instructions even if the reply omits runtime', async t => {
  for (const [code, hint] of [
    ['DEPENDENCY_FAILED', /go.mod.*go.sum.*模块代理/],
    ['BUILD_FAILED', /模块代理.*go build/],
    ['BUILD_TIMEOUT', /Go 构建超时/],
    ['OUTPUT_INVALID', /Go 构建产物/],
    ['START_FAILED', /Go 服务.*PORT/]
  ]) {
    const { run, io, put, calls } = setup(t)
    put('go.mod', 'module example.invalid/app\n')
    put('main.go', 'package main\nfunc main(){}')
    const send = io.send
    io.send = async (...args) => {
      const result = await send(...args)
      if (args[1] !== 'PUT') return result
      return { ...result, status: 'failed', error_code: code, verified_release_id: undefined,
        downloads: 0, cache_hits: 0 }
    }
    const result = await run(async ({ id }, post) => post({ id, value: 'publish' }), ['--runtime','go'])
    assert.equal(result.status, 'failed')
    assert.equal(result.code, code)
    assert.match(result.message, hint)
    assert.doesNotMatch(result.message, /npm|安装脚本/)
    assert.equal(calls.filter(path => path.endsWith('/source')).length, 1)
    assert.equal(result.url, undefined)
  }
})

test('runtime import is an explicit selection, never part of source or browser state', async t => {
  const { put, run, io, calls } = setup(t)
  put('package.json', JSON.stringify({ scripts: { start: 'node server.js' } }))
  put('server.js', 'console.log(Boolean(process.env.YES_API_TOKEN && process.env.LOGIN_PASSWORD))')
  put('.env.local', 'YES_API_TOKEN=local-example\nUNUSED=not-chosen')
  const send = io.send
  io.send = async (...args) => {
    const [,method,path,data] = args
    const response = await send(...args)
    if (path.endsWith('/releases')) {
      assert.equal(data.runtime_config.set.YES_API_TOKEN, 'local-example')
      assert.equal(data.runtime_config.set.LOGIN_PASSWORD, 'manual-example')
      assert.equal(Object.keys(data.runtime_config.set).length, 2)
      response.runtime_configured = true
    }
    if (method === 'PUT') assert.ok(!('.env.local' in unzipSync(data)))
    return response
  }
  const result = await run(async (state, post) => {
    assert.deepEqual(calls, ['me'])
    assert.doesNotMatch(JSON.stringify(state), /local-example|not-chosen|UNUSED/)
    assert.equal(state.review.settings.length, 2)
    assert.equal((await post({ id: state.id, value: 'publish' })).status, 400)
    await post({ id: state.id, value: 'publish', settings: [{mode:'import'}, {mode:'enter', value:'manual-example'}] })
  }, ['--runtime','node'])
  assert.equal(result.status, 'verified', result.message)
  assert.doesNotMatch(JSON.stringify(result), /local-example|manual-example/)
})

test('changed config aborts before app creation', async t => {
  const { put, run, calls } = setup(t)
  put('package.json', JSON.stringify({ scripts: {start: 'node app.js'} }))
  put('app.js', 'const { LOGIN_PASSWORD } = process.env')
  put('.env.local', 'LOGIN_PASSWORD=demo-A')
  const result = await run(async ({id}, post) => {
    put('.env.local', 'LOGIN_PASSWORD=demo-B')
    await post({id,value:'publish',settings:[{mode:'import'}]})
  }, ['--runtime','node'])
  assert.match(result.message, /配置已变化/)
  assert.deepEqual(calls, ['me'])
})

test('older services receive neither settings nor source', async t => {
  const { put, run, io, calls } = setup(t)
  put('package.json', JSON.stringify({ scripts: {start: 'node app.js'} }))
  put('app.js', 'const token = process.env.YES_TOKEN')
  put('.env.local', 'YES_TOKEN=test-only')
  const original = io.send
  io.send = async (...args) => {
    if (args[2] === 'runtime-config') {
      assert.equal(args[3], undefined)
      throw Object.assign(new Error(), {status:404})
    }
    return original(...args)
  }
  const result = await run(async ({id},post) => {
    await post({id,value:'publish',settings:[{mode:'import'}]})
  }, ['--runtime','node'])
  assert.match(result.message,/源码和配置都未上传/)
  assert.deepEqual(calls, ['me'])
})
