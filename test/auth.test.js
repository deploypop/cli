import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { runAuth } from '../src/auth.js'

const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const token = id + '.' + '1'.repeat(64)
const identity = { email: 'demo@example.test', workspace_id: 'test-workspace' }
const code = '00123456'

function fixture() {
  let value = null, requestHash
  const calls = [], output = [], inputs = [identity.email, code]
  const vault = {
    getPassword() { return value },
    setPassword(raw) { value = raw },
    deletePassword() { value = null }
  }
  const io = {
    vault,
    print: line => output.push(line),
    ask: async (prompt, hidden) => {
      if (!prompt.startsWith('邮箱')) assert.equal(hidden, true)
      assert.ok(inputs.length)
      return inputs.shift()
    },
    async send(origin, method, path, data, bearer) {
      assert.equal(origin, 'http://127.0.0.1:8080')
      calls.push(method + ' ' + path)
      if (path === 'auth/challenges') {
        assert.deepEqual(Object.keys(data).sort(), ['email', 'request_hash'])
        requestHash = data.request_hash
        return { challenge_id: id }
      }
      if (method === 'POST') {
        assert.equal(createHash('sha256').update(Buffer.from(data.proof, 'hex')).digest('hex'), requestHash)
        if (path.endsWith('/resend')) return {}
        assert.equal(data.code, code)
        assert.equal(data.challenge_id, id)
        return { ...identity, token }
      }
      assert.equal(bearer, token)
      if (method === 'DELETE') return
      if (path === 'auth/sessions') return [{ session_id: id, current: true, device_name: 'laptop', last_used_at: 'now' }]
      return identity
    }
  }
  return { run: (...args) => runAuth(args, io), calls, output, vault, io, inputs }
}

test('login uses an origin-bound secret and logout removes only the current token', async () => {
  const {run, vault, output, calls} = fixture()
  await run('login', '--local')
  assert.equal(JSON.parse(vault.getPassword()).token, token)
  await run('login')
  await run('whoami')
  await run('sessions')
  await run('logout', '--device', id.replaceAll('a', 'b'))
  assert.ok(vault.getPassword())
  await run('logout')
  assert.equal(vault.getPassword(), null)
  assert.equal(calls.filter(s => s === 'POST auth/challenges').length, 1)
  assert.equal(calls.at(-1), 'DELETE auth/sessions/current')
  assert.ok(output.join('').includes('个人工作区'))
  for (const v of [token, code]) assert.ok(!output.join('').includes(v))
  await assert.rejects(run('whoami'), /请先/)
})

test('resend stays bound to the original request', async () => {
  const {run, calls, inputs} = fixture()
  inputs.splice(1,0,'r')
  await run('login', '--local')
  assert.equal(calls[1], 'POST auth/challenges/' + id + '/resend')
})

test('reject plaintext, credentials in URLs and token arguments before any network access', async () => {
  const {run, calls} = fixture()
  for (const url of ['http://example.test', 'https://user@example.test', 'https://example.test/path']) {
    await assert.rejects(run('login', '--api', url))
  }
  await assert.rejects(run('login', '--token', token))
  assert.deepEqual(calls, [])
})

test('revoke if keyring write fails', async () => {
  const {run, calls, vault} = fixture()
  vault.setPassword = () => { throw Error('locked') }
  await assert.rejects(run('login', '--local'), /已撤销/)
  assert.equal(calls.at(-1), 'DELETE auth/sessions/current')
  assert.equal(vault.getPassword(), null)
})

test('failed logout retains credentials for retry, 401 clears stale tokens', async () => {
  const {run, vault, io} = fixture()
  await run('login','--local')
  io.send = async () => { throw Error('offline') }
  await assert.rejects(run('logout'), /未确认/)
  assert.ok(vault.getPassword())
  io.send = async () => { throw Object.assign(Error('expired'), {status:401}) }
  await assert.rejects(run('whoami'), /expired/)
  assert.equal(vault.getPassword(), null)
})

test('fresh managed login does not ask for an endpoint', async () => {
  const { run, io } = fixture()
  const send = io.send
  io.send = (origin, ...args) => {
    assert.equal(origin, 'https://api.deploypop.com')
    return send('http://127.0.0.1:8080', ...args)
  }
  await run('login')
})

test('re-authentication stays on the previously selected private service', async () => {
  const { run, inputs, io, vault } = fixture()
  await run('login', '--local')
  const original = io.send
  let first = true
  io.send = async (...args) => {
    if (first) {
      first = false
      throw Object.assign(Error('expired'), { status: 401 })
    }
    return original(...args)
  }
  inputs.push(identity.email, code)
  await run('login')
  assert.equal(JSON.parse(vault.getPassword()).origin, 'http://127.0.0.1:8080')
})

test('managed and operator profiles use separate credential entries', async () => {
  const { credentialSlot } = await import('../src/auth.js')
  assert.equal(credentialSlot(), 'current')
  assert.equal(credentialSlot('pilot'), 'profile-pilot')
  for (const invalid of ['../other', 'user@example.test', 'x'.repeat(33)]) assert.throws(() => credentialSlot(invalid))
})

test('app quota denials stay distinct from temporary queue saturation', async t => {
  const { request } = await import('../src/auth.js')
  for (const [status, message] of [
    ['static_app_limit', /静态应用名额已满/], ['backend_app_limit', /后端应用名额已满/],
    ['app_limit', /已创建 11 个应用/], ['rate_limited', /队列繁忙/]
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ status }, { status: 429 }))
    await assert.rejects(request('https://example.invalid', 'POST', 'apps', {}, token),
      e => e.status === 429 && !e.retryable && message.test(e.message))
    mock.mock.restore()
  }
})
