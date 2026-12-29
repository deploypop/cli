import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { platform } from '../src/platform.js'

test('operator commands require an explicit private profile and a bounded version', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-operator-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'config')
  const invoke = () => assert.fail('unexpected ssh')
  writeFileSync(config, '', { mode: 0o644 })
  chmodSync(config, 0o644)
  symlinkSync(config, config + '.link')
  for (const path of [undefined, 'config', config, config + '.link']) {
    assert.throws(() => platform(['check'], path, invoke), /SSH_CONFIG/)
  }
  chmodSync(config, 0o600)
  for (const args of [['deploy'], ['deploy', '../v'], ['deploy', 'a;true'], ['prepare', '-x'],
    ['check', 'v'], ['deploy', 'v', 'a'], ['approve', 'v']]) {
    assert.throws(() => platform(args, config, invoke), /deploypop platform/)
  }
  const receipt = { status: 'verified', version: 'v', generation: 2, digest: 'f'.repeat(64) }
  for (const args of [['check'], ['deploy', 'v'], ['prepare', 'v']]) {
    const expected = { ...receipt, status: args[0] === 'prepare' ? 'prepared' : 'verified' }
    const result = platform(args, config, (file, argv) => {
      assert.equal(file, '/usr/bin/ssh')
      assert.ok(argv.includes('StrictHostKeyChecking=yes'))
      assert.deepEqual(argv.slice(-args.length - 4), ['deploypop-operator', 'sudo', '-n',
        '/usr/local/sbin/deploypop-platform', ...args])
      return { status: 0, stdout: JSON.stringify({ ...expected, extra: 'private' }) }
    })
    assert.deepEqual(result, expected)
  }
  for (const change of [{ version: 'other' }, { status: 'prepared' }, { digest: '' }, { generation: 0 }]) {
    assert.throws(() => platform(['deploy', 'v'], config, () => ({
      status: 0, stdout: JSON.stringify({ ...receipt, ...change })
    })), /unverified/)
  }
  assert.throws(() => platform(['check'], config, () => ({ status: 1, stderr: 'private' })), /unverified/)
})

test('managed releases use their own command and refuse incomplete evidence', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-managed-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'config')
  writeFileSync(config, '', { mode: 0o600 })
  const result = { version: 'B', generation: 2, digest: '0'.repeat(64), status: 'verified' }
  const invoke = (args, extra = {}) => platform(['live', ...args], config, (cmd, argv) => {
    assert.ok(argv.includes('deploypop-release'))
    assert.deepEqual(argv.slice(-args.length - 1), ['/usr/local/sbin/deploypop-release', ...args])
    return { status: 0, stdout: JSON.stringify({ ...result, ...extra }) }
  })
  const probes = { ingress: 'verified', mail: 'transport-only' }
  assert.throws(() => invoke(['deploy', 'B']), /unverified/)
  assert.deepEqual(invoke(['deploy', 'B'], probes), { ...result, ...probes })
  assert.throws(() => invoke(['adopt', 'A'], probes), /unverified/)
  for (const args of [['sign', 'B'], ['prepare', '../B'], ['deploy', 'B;', 'x'], ['check', 'B'],
    ['rollback'], ['build', 'api'], ['activate', 'B'], ['stop'], ['deploy', 'B', '--worker'],
    ['mail-check', 'other'], ['submit', 'B'], ['recover', '--force']]) {
    assert.throws(() => invoke(args), /deploypop platform/)
  }
})

test('only detached signatures cross SSH and reviewed files cannot be overwritten', async t => {
  const { createHash } = await import('node:crypto')
  const dir = mkdtempSync(join(tmpdir(), 'dp-review-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'config')
  const file = join(dir, 'local signature')
  writeFileSync(config, '', { mode: 0o600 })
  writeFileSync(file, Buffer.alloc(64, 42))
  const data = Buffer.from('{"version":"B"}')
  const digest = createHash('sha256').update(data).digest('hex')
  const receipt = { version: 'B', generation: 2, digest }
  platform(['live', 'submit', 'B', file], config, (cmd, argv, opts) => {
    assert.ok(!argv.includes(file))
    assert.deepEqual(opts.input, Buffer.alloc(64, 42))
    return { status: 0, stdout: JSON.stringify({ ...receipt, status: 'signed' }) }
  })
  const review = document => platform(['live', 'review', 'B', file + '.json'], config, () => ({
    status: 0, stdout: JSON.stringify({ ...receipt, status: 'review', document })
  }))
  assert.throws(() => review('AA=='), /unverified/)
  review(data.toString('base64'))
  assert.throws(() => review(data.toString('base64')), /EEXIST/)
})

test('live prepare keeps registry and worker settings on the hosts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dp-prepare-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'config')
  writeFileSync(config, '', { mode: 0o600 })
  const expected = { status: 'prepared', version: 'B', generation: 2,
    digest: '1'.repeat(64), rescue: '2'.repeat(64) }
  const prepare = response => platform(['live', 'prepare', 'B'], config, (_, argv, options) => {
    assert.deepEqual(argv.slice(-6), ['deploypop-release', 'sudo', '-n',
      '/usr/local/sbin/deploypop-release', 'prepare', 'B'])
    assert.equal(options.input, undefined)
    return { status: 0, stdout: JSON.stringify(response) }
  })
  assert.deepEqual(prepare({ ...expected, registry: 'private', worker: 'private' }), expected)
  assert.throws(() => prepare({ ...expected, rescue: 'bad' }), /unverified/)
  for (const option of ['--registry', '--docker-config', '--worker-context', '--worker-context-user']) {
    assert.throws(() => platform(['live', 'prepare', 'B', option, 'other'], config,
      () => assert.fail('unexpected SSH')), /deploypop platform/)
  }
})
