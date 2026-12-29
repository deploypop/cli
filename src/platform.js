import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const usage = 'deploypop platform prepare VERSION | deploy VERSION | check | live ACTION [VERSION] [FILE]'
const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}(-rescue)?$/.test(value)
const sha = data => createHash('sha256').update(data).digest('hex')
const roles = ['api', 'gateway', 'website', 'build-agent', 'publisher', 'migrate', 'invite', 'prewarm']
const failure = 'Platform result unverified. Check the selected environment and release state before retrying.'

function privateFile(path, limit) {
  const st = lstatSync(path)
  if (!st.isFile() || st.size > limit || st.size < 1 || st.nlink !== 1)
    throw Error('Expected one regular file within the size limit.')
  return readFileSync(path)
}

function sources(dir) {
  const st = lstatSync(dir)
  if (!st.isDirectory() || (st.mode & 0o077) || st.uid !== process.getuid() ||
      readdirSync(dir).length !== roles.length) throw Error('Expected a private directory of eight role ZIPs.')
  const chunks = []
  for (const role of roles) {
    const bytes = privateFile(join(dir, role + '.zip'), 25 << 20)
    const length = Buffer.alloc(4)
    length.writeUInt32BE(bytes.length)
    chunks.push(length, bytes)
  }
  return Buffer.concat(chunks)
}

export function platform(args, config, run = spawnSync) {
  const live = args[0] === 'live'
  const [action, name, file] = live ? args.slice(1) : args
  const noName = live ? ['check', 'preflight', 'mail-check', 'recover'] : ['check']
  const named = live ? ['capture', 'prepare', 'deploy', 'adopt', 'rollback'] : ['prepare', 'deploy']
  const transfer = ['stage', 'review', 'inspect', 'submit', 'attest']
  const count = args.length - Number(live)
  if (!(noName.includes(action) && count === 1) &&
      !(valid(name) && ((named.includes(action) && count === 2) ||
        (live && transfer.includes(action) && count === 3 && file)))) throw Error(usage)
  if (live && ["stage", "capture", "prepare", "deploy"].includes(action) &&
      (name.length > 48 || name.endsWith("-rescue"))) throw Error(usage)
  const profile = config && isAbsolute(config) && lstatSync(config, { throwIfNoEntry: false })
  if (!profile || !profile.isFile() || profile.uid !== process.getuid() || (profile.mode & 0o777) !== 0o600)
    throw Error('Set DEPLOYPOP_OPERATOR_SSH_CONFIG to your private absolute SSH profile (0600).')
  let input
  if (action === 'stage') input = sources(file)
  if (['submit', 'attest'].includes(action)) {
    input = privateFile(file, 64)
    if (input.length !== 64) throw Error('Expected a detached Ed25519 signature.')
  }
  const res = run('/usr/bin/ssh', ['-F', config, '-T', '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', live ? 'deploypop-release' : 'deploypop-operator', 'sudo', '-n',
    live ? '/usr/local/sbin/deploypop-release' : '/usr/local/sbin/deploypop-platform',
    action, ...(name ? [name] : [])],
  { input, encoding: 'utf8', stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
  if (res.status !== 0) throw Error(failure)
  let result
  try { result = JSON.parse(res.stdout) } catch { throw Error(failure) }
  const expected = { stage: 'staged', capture: 'captured', review: 'review', inspect: 'inventory',
    submit: 'signed', attest: 'attested', prepare: 'prepared', preflight: 'preflight',
    'mail-check': 'mail-verified', recover: 'recovered' }[action] || 'verified'
  if (result?.status !== expected || !valid(result.version) || (name && result.version !== name) ||
      !Number.isSafeInteger(result.generation) || result.generation < 1 ||
      typeof result.digest !== 'string' || !/^[0-9a-f]{64}$/.test(result.digest) ||
      (action === 'stage' && sha(input) !== result.digest)) throw Error(failure)
  const { status, version, generation, digest } = result
  const receipt = { status, version, generation, digest }
  if (action === 'review' || action === 'inspect') {
    const bytes = Buffer.from(result.document, 'base64')
    if (sha(bytes) !== digest) throw Error(failure)
    writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  }
  if (action === 'prepare' && result.rescue) {
    if (!/^[a-f0-9]{64}$/.test(result.rescue)) throw Error(failure)
    receipt.rescue = result.rescue
  }
  if (live && ['preflight', 'verified', 'recovered'].includes(status)) {
    if (result.ingress !== 'verified' || result.mail !== 'transport-only') throw Error(failure)
    Object.assign(receipt, { ingress: result.ingress, mail: result.mail })
  }
  return receipt
}
