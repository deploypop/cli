import { randomBytes, createHash } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

export const managed = 'https://api.deploypop.com'
const local = 'http://127.0.0.1:8080'
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const tokenPattern = /^[a-f0-9-]{36}\.[a-f0-9]{64}$/
export const help = `deploypop login [--local | --api https://HOST]
deploypop whoami
deploypop sessions
deploypop logout [--device SESSION_ID]`

export class Notice extends Error {}
function endpoint(value) {
  if (value === local) return value
  let url
  try { url = new URL(value) } catch { throw new Notice('请输入有效的 HTTPS 服务地址。') }
  if (url.protocol !== 'https:' || url.origin !== value.replace(/\/$/, ''))
    throw new Notice('仅支持 HTTPS 服务地址，不要包含路径、凭据或参数。')
  return url.origin
}

export function terminal() {
  let muted = false
  const output = new Writable({
    write(chunk, encoding, done) {
      if (muted) done()
      else process.stderr.write(chunk, encoding, done)
    }
  })
  const input = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  const controller = new AbortController()
  input.on('SIGINT', () => controller.abort())
  input.on('close', () => controller.abort())
  return {
    async ask(prompt, hidden = false) {
      if (!process.stdin.isTTY) throw new Notice('请在交互式终端登录，验证码无需写进命令。')
      process.stderr.write(prompt)
      muted = hidden
      try { return (await input.question('', { signal: controller.signal })).trim() }
      catch { throw new Notice('已取消登录。') }
      finally {
        muted = false
        if (hidden) process.stderr.write('\n')
      }
    },
    close: () => input.close()
  }
}

export const quotaMessages = new Map([
  ['static_app_limit', '静态应用名额已满（10 个，含 Vite）。可在原目录更新已有应用。'],
  ['backend_app_limit', '后端应用名额已满（1 个）。所有 Node.js 应用共用此名额，包括无数据库、SQLite、MySQL 和 PostgreSQL 应用。'],
  ['app_limit', '已创建 11 个应用。请用 deploypop list 查看，回原目录更新，或用 deploypop link --app APP_ID 绑定已有应用。']
])

export async function request(origin, method, path, data, token, key) {
  const binary = Buffer.isBuffer(data)
  const publish = /^(apps|releases)(\/|$)/.test(path)
  const headers = { Accept: 'application/json' }
  if (data) headers['Content-Type'] = binary ? (path.endsWith('/migration') ? 'application/octet-stream' : 'application/zip') : 'application/json'
  if (key) headers['Idempotency-Key'] = key
  if (token) headers.Authorization = 'Bearer ' + token
  let response
  try {
    response = await fetch(origin + '/v1/' + path, {
      method, headers, redirect: 'error', signal: AbortSignal.timeout(binary ? 310000 : 15000),
      body: binary ? data : data ? JSON.stringify(data) : undefined
    })
  } catch { throw Object.assign(new Notice('网络连接中断，请稍后重试。'), { retryable: true }) }
  if (!response.ok) {
    if (publish && response.status === 429) {
      const detail = await response.json().catch(() => null)
      const message = quotaMessages.get(detail?.status)
      if (message) throw Object.assign(new Notice(message), { status: 429 })
    }
    const interrupted = binary && [408, 502, 504].includes(response.status)
    const message = interrupted ? '上传连接超时，请用 deploypop status 核对进度，未完成时在原目录重试 deploypop deploy。' : (publish && ({
      400: '项目或请求信息不完整。',
      404: '找不到应用或发布记录。请核对账号、服务地址和目录绑定。',
      409: path.endsWith('/rollbacks')
        ? '当前版本已变化，或目标版本不可恢复。请用 deploypop history 核对后重试。'
        : '应用的发布状态已变化，请重新执行 deploypop deploy 确认。',
      410: '上传已过期，请重新执行 deploypop deploy。',
      413: '项目包超过大小限制。',
      422: '归档内容与登记信息不符，或包含不支持的文件。请重新预览。',
      429: '上传或构建队列繁忙，请稍后再试。',
      503: '上传服务暂不可用，请稍后重试。'
    })[response.status]) || {
      400: '请检查邮箱和输入格式。',
      401: path === 'auth/challenges' ? '该邮箱暂时无法登录。请核对邮箱拼写，或联系支持。' : '会话无效或已过期，请重新登录。',
      403: '撤销其他设备需要最近 5 分钟内登录。请先退出当前设备，再重新登录。',
      404: '未找到这台设备。',
      429: '请求过于频繁，请稍后再试。',
      503: path.startsWith('auth/challenges') ? '验证码投递暂未确认，请稍后再试。' : '登录服务暂不可用，请稍后再试。'
    }[response.status] || '请求失败，请稍后重试。'
    throw Object.assign(new Notice(message), { status: response.status, retryable: interrupted || response.status >= 500 })
  }
  if (response.status !== 204) {
    try { return await response.json() }
    catch { throw Object.assign(new Notice('服务响应不完整，请重试。'), { retryable: true }) }
  }
}

export function safe(value) {
  return String(value).replace(/[\p{Cc}\p{Cf}]/gu, '')
}
function show(me, print) {
  print('已登录 ' + safe(me.email) + ' · 个人工作区 ' + safe(me.workspace_id))
}

async function signIn(origin, ask, send, print) {
  print('登录 ' + origin + (origin === managed ? '。首次验证邮箱即免费注册。每个账号可发布 10 个静态网页和 1 个 Node.js 应用，后者可带一个数据库。' : '。首次验证后会自动创建个人账号和工作区。'))
  const email = (await ask('邮箱：', false, 'email')).trim()
  const secret = randomBytes(32)
  const proof = secret.toString('hex')
  const request_hash = createHash('sha256').update(secret).digest('hex')
  const { challenge_id } = await send(origin, 'POST', 'auth/challenges', { email, request_hash })
  if (!idPattern.test(challenge_id)) throw new Notice('登录响应格式有误。')
  print('请查看邮箱和垃圾邮件。验证码 5 分钟内有效，60 秒后可输入 r 重发。')
  print('请只在发起登录的终端输入验证码，不要转发。')
  let remaining = 5
  while (remaining > 0) {
    const code = await ask('8 位验证码（输入隐藏）：', true, 'code')
    if (code.toLowerCase() === 'r') {
      try {
        await send(origin, 'POST', 'auth/challenges/' + challenge_id + '/resend', { proof })
        print('已重发，请使用最新的验证码。')
      } catch (err) {
        if (err.status !== 429) throw err
        print('暂不能重发，可用原验证码或稍后再试。')
      }
      continue
    }
    if (!/^[0-9]{8}$/.test(code)) { print('请输入 8 位数字。'); continue }
    try {
      const result = await send(origin, 'POST', 'auth/sessions', {
        challenge_id, proof, code, device_name: process.platform + '-' + randomBytes(3).toString('hex')
      })
      if (!tokenPattern.test(result.token)) throw new Notice('登录响应格式有误。')
      return result
    } catch (err) {
      if (err.status !== 401) throw err
      remaining--
      if (remaining) print('验证码错误或已过期，请检查后重试。')
    }
  }
  throw new Notice('验证未通过，请重新登录。')
}

export function credentials(vault) {
  let saved
  try {
    const raw = vault.getPassword()
    if (raw) {
      saved = JSON.parse(raw)
      if (!tokenPattern.test(saved.token) || endpoint(saved.origin) !== saved.origin) throw Error()
    }
  } catch { throw new Notice('无法读取系统凭据库，请先解锁。不会改用明文文件。') }

  return saved
}

export async function runAuth(args, { vault, ask, print, send = request }) {
  const [cmd, flag, value] = args
  const target = cmd === 'logout' && flag === '--device' && args.length === 3 && idPattern.test(value)
  const login = cmd === 'login' && ((flag === '--local' && args.length === 2) ||
    (flag === '--api' && args.length === 3) || args.length === 1)
  if (!login && !target && !(args.length === 1 && ['whoami', 'sessions', 'logout'].includes(cmd)))
    throw new Notice(help)

  const saved = credentials(vault)
  let previousOrigin
  if (saved) {
    const { origin, token } = saved
    try {
      if (cmd === 'logout') {
        await send(origin, 'DELETE', 'auth/sessions/' + (target ? value : 'current'), null, token)
        if (!target || value === token.split('.')[0]) vault.deletePassword()
        print(target ? '已撤销指定设备。' : '已退出当前设备。')
      } else if (cmd === 'sessions') {
        const devices = await send(origin, 'GET', 'auth/sessions', null, token)
        for (const d of devices) print([d.current ? '当前' : '其他', d.device_name, d.last_used_at, d.session_id].map(safe).join('  '))
      } else {
        if (login && flag && endpoint(flag === '--local' ? local : value) !== origin)
          throw new Notice('当前已登录其他服务。请先执行 deploypop logout。')
        const me = await send(origin, 'GET', 'me', null, token)
        show(me, print)
        if (login) return { origin, token, me }
      }
      return
    } catch (err) {
      if (err.status !== 401) {
        if (cmd === 'logout' && !err.status) throw new Notice('退出未确认，请联网后重试。')
        throw err
      }
      previousOrigin = origin
      vault.deletePassword()
      if (cmd === 'logout' && !target) { print('会话已失效，本机凭据已清除。'); return }
      if (!login) throw err
    }
  }
  if (!login) {
    if (cmd === 'logout' && !target) return print('本机已退出。')
    throw new Notice('请先执行 deploypop login。')
  }
  const origin = endpoint(flag === '--local' ? local : value ?? previousOrigin ?? managed)
  const result = await signIn(origin, ask, send, print)
  try {
    vault.setPassword(JSON.stringify({ origin, token: result.token }))
  } catch {
    try { await send(origin, 'DELETE', 'auth/sessions/current', null, result.token) }
    catch { throw new Notice('凭据保存失败，服务端撤销未确认。请在其他设备上检查会话。') }
    throw new Notice('无法保存至系统凭据库，已撤销新会话。请先解锁凭据库。')
  }
  show(result, print)
  return { origin, token: result.token, me: result }
}

export function credentialSlot(profile) {
  if (!profile) return 'current'
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(profile)) throw new Notice('DEPLOYPOP_PROFILE 请使用小写字母、数字、下划线或短横线，最长 32 位。')
  return 'profile-' + profile
}

export async function keyring() {
  const { Entry } = await import('@napi-rs/keyring')
  return new Entry('deploypop.cli', credentialSlot(process.env.DEPLOYPOP_PROFILE), { linux: { store: 'secret-service' } })
}

export async function authCommand(args) {
  const io = terminal()
  try {
    const vault = await keyring()
    await runAuth(args, { vault, ask: io.ask, print: console.log })
  } catch (err) {
    console.error(err instanceof Notice ? err.message : '登录操作失败，请检查 CLI 依赖和系统凭据库。')
    process.exitCode = 1
  } finally { io.close() }
}
