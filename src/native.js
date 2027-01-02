// The npm entry point owns login, consent and the existing project binding.
// Only a signed, platform-specific executable may receive a confirmed upload.
import { createHash, randomUUID, verify } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const releases = 'https://github.com/deploypop/cli/releases/'
const key = readFileSync(new URL('./native.pub', import.meta.url))
const platform = process.platform + '-' + process.arch
const maxManifest = 32768
const maxBinary = 48 << 20
const interval = 86400000
const stable = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/
const digest = data => createHash('sha256').update(data).digest('hex')
const newer = (v, old) => {
  const [a,b,c] = v.split('.').map(Number), [x,y,z] = old.split('.').map(Number)
  return (a-x || b-y || c-z) > 0
}
export function assetName(target) {
  if (!/^(linux|darwin|win32)-(arm64|x64)$/.test(target)) throw Error('Unsupported target')
  return 'deploypop-' + target + (target.startsWith('win32-') ? '.exe' : '')
}

export function inspect(raw, target, publicKey = key) {
  if (Buffer.byteLength(raw) > maxManifest) throw Error('Oversized manifest')
  const {payload, signature} = JSON.parse(raw)
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature,'base64'))) throw Error('Invalid signature')
  const {name, protocol, version, assets} = JSON.parse(payload)
  if (name !== 'deploypop-native' || protocol !== 1 || typeof version !== 'string' || !stable.test(version))
    throw Error('Invalid native release')
  const file = assetName(target)
  const {sha256, size} = assets[file]
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) || size < 1 || size > maxBinary) throw Error('Invalid asset')
  return {version, file, sha256, size}
}

async function download(url, limit, fetcher, timeout) {
  const signal = AbortSignal.timeout(timeout)
  for (let i=0; i<5; i++) {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.port || u.username || u.password ||
        !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(u.hostname))
      throw Error('Untrusted redirect')
    const res = await fetcher(u.href, { signal, redirect:'manual', credentials:'omit', cache:'no-store' })
    if ([301,302,303,307,308].includes(res.status)) {
      await res.body?.cancel()
      url = new URL(res.headers.get('location') || 'about:blank', u)
      continue
    }
    if (res.status !== 200 || !res.body || Number(res.headers.get('content-length')) > limit) {
      await res.body?.cancel()
      throw Error('Download failed')
    }
    let size = 0
    const parts = []
    for await (const part of res.body) {
      if ((size += part.length) > limit) throw Error('Download too large')
      parts.push(part)
    }
    return Buffer.concat(parts)
  }
  throw Error('Redirect loop')
}

function read(file, max) {
  const st = lstatSync(file)
  if (!st.isFile() || st.nlink !== 1 || st.size > max) throw Error('Invalid cache file')
  return readFileSync(file)
}
function atomic(dir, name, data) {
  const tmp = join(dir, randomUUID())
  try {
    writeFileSync(tmp, data, {mode:0o600, flag:'wx', flush:true})
    renameSync(tmp, join(dir, name))
  } finally { rmSync(tmp,{force:true}) }
}
function check(bytes, info) {
  if (bytes.length !== info.size || digest(bytes) !== info.sha256) throw Error('Invalid binary')
}
function environment() {
  const env = {}
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
  return env
}
function probe(file, version, cwd) {
  const p = spawnSync(file, ['--bridge-version'], { cwd, env:environment(), timeout:5000,
    encoding:'utf8', windowsHide:true, maxBuffer:2048, stdio:['ignore','pipe','ignore'] })
  if (p.status !== 0 || p.stdout.trim() !== 'deploypop-native/1 '+version+' '+platform) throw Error('Incompatible executable')
}

// Private, immutable installs. Reverify both manifest and executable on every
// selection. An active process keeps its original path across later upgrades.
export async function selectNative({root = homedir(), publicKey = key, fetcher = fetch,
  now = Date.now(), env = process.env} = {}) {
  if (env.DEPLOYPOP_NATIVE === '0') return null
  const pilot = env.DEPLOYPOP_NATIVE_CHANNEL === 'pilot'
  const dir = join(root,'.deploypop','native',pilot ? 'pilot-v1' : 'v1',platform)
  const offline = env.DEPLOYPOP_SKILL_AUTO_UPDATE === '0' || env.DEPLOYPOP_NATIVE_AUTO_UPDATE === '0' ||
    /^(1|true)$/i.test(env.npm_config_offline || env.NPM_CONFIG_OFFLINE || '')
  function cached(slot) {
    try {
      const id = read(join(dir,slot), 64).toString()
      if (!/^[a-f0-9]{64}$/.test(id)) return
      const path = join(dir,id)
      if (!lstatSync(path).isDirectory()) return
      const raw = read(join(path,'manifest.json'),maxManifest)
      const info = inspect(raw,platform,publicKey)
      if (digest(raw) !== id) return
      return {...info, id, path, bin:join(path,info.file)}
    } catch { return }
  }
  function usable(info) {
    if (!info) return
    try {
      check(read(info.bin,info.size),info)
      probe(info.bin, info.version, info.path)
      return info
    } catch { return }
  }
  function current() { return usable(cached('current')) || usable(cached('previous')) || null }
  function due() {
    try {
      const at = Number(read(join(dir,'checked'),32))
      return !(Number.isSafeInteger(at) && now >= at && now-at < interval)
    } catch { return true }
  }
  let lock
  try {
    assetName(platform)
    for (const d of [join(root,'.deploypop'),join(root,'.deploypop','native'),join(root,'.deploypop','native','v1'),dir]) {
      mkdirSync(d,{recursive:true,mode:0o700})
      const st = lstatSync(d)
      if (!st.isDirectory() || (process.platform !== 'win32' && (st.mode & 0o022))) return null
    }
    if (offline || !due()) return current()
    const guard = join(dir,'updating')
    try { mkdirSync(guard) } catch (e) {
      if (e.code !== 'EEXIST' || now-lstatSync(guard).mtimeMs < 300000) return current()
      renameSync(guard,join(dir,'stale-'+randomUUID()))
      mkdirSync(guard)
    }
    lock = guard
    if (!due()) return current()
    atomic(dir,'checked',String(now))
    const channel = pilot ? 'download/v0.7.0/' : 'latest/download/'
    const raw = await download(releases+channel+'deploypop-native.json',maxManifest,fetcher,10000)
    const info = inspect(raw,platform,publicKey)
    if (pilot && info.version !== '0.7.0') return current()
    const old = cached('current') || cached('previous')
    const id = digest(raw)
    if (old && !newer(info.version,old.version) && (old.id !== id || usable(old))) return current()
    const bytes = await download(releases+'download/v'+info.version+'/'+info.file,info.size,fetcher,30000)
    check(bytes,info)
    const tmp = mkdtempSync(join(dir,'stage-'))
    try {
      writeFileSync(join(tmp,'manifest.json'),raw,{mode:0o600,flag:'wx'})
      const bin = join(tmp,info.file)
      writeFileSync(bin,bytes,{mode:0o700,flag:'wx'})
      probe(bin,info.version,tmp)
      const dest = join(dir,id)
      try { renameSync(tmp,dest) }
      catch (err) {
        if (!['EEXIST','ENOTEMPTY','EPERM'].includes(err.code)) throw err
        renameSync(dest,join(dir,'retired-'+randomUUID()))
        renameSync(tmp,dest)
      }
      if (old && old.id !== id && usable(old)) atomic(dir,'previous',old.id)
      atomic(dir,'current',id)
    } finally { rmSync(tmp,{recursive:true,force:true}) }
  } catch { /* Setup can fall back before any user action. */ }
  finally { if (lock) { try { rmSync(lock,{recursive:true,force:true}) } catch {} } }
  return current()
}

// No credentials in argv, environment, logs, update requests or cache.
export async function sendNative(info, {origin, token, release, zip, legacy = false}) {
  check(read(info.bin,info.size),info)
  const header = JSON.stringify({origin,token,legacy,app:release.app_id,id:release.release_id,
    sha:release.source_sha256,size:zip.length})+'\n'
  const child = spawn(info.bin,['--bridge-upload'],{cwd:info.path,env:environment(),
    windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:340000})
  const output = await new Promise((resolve,reject)=>{
    const chunks = []
    let size = 0
    child.once('error',reject)
    child.stdin.on('error',reject)
    child.stdout.on('data',chunk=>{
      if ((size+=chunk.length)>1048576) child.kill()
      else chunks.push(chunk)
    })
    child.once('close',code=>{
      if (code!==0 || size>1048576) reject(Error('Native upload interrupted'))
      else resolve(Buffer.concat(chunks))
    })
    child.stdin.write(header)
    child.stdin.end(zip)
  })
  return JSON.parse(output)
}
