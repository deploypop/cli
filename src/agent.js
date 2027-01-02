import { runtimes } from './plugins.js'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Notice, keyring, managed, credentials, safe } from './auth.js'
import { PreviewError } from './preview.js'
import { project } from './projects.js'

const page = readFileSync(new URL('./authorize.html', import.meta.url))
const cancelled = new Notice('已取消，没有上传。')
const timeout = new Notice('本机确认超时，没有上传。请重新发起发布。')

function launch(url) {
  const [cmd, ...args] = process.platform === 'darwin' ? ['/usr/bin/open', url]
    : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : ['xdg-open', url]
  // Never print the authorization URL or pass it through a command shell.
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(() => { child.unref(); resolve() }, 5000)
    child.once('error', () => { clearTimeout(timer); reject() })
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject() })
  })
}

// One loopback listener per run. Only the browser receives the capability.
// A numbered question can be consumed once, even with multiple tabs.
async function browser(open, limit) {
  const key = randomBytes(32).toString('hex')
  let pending, origin, counter = 0, finish
  let state = { kind: 'busy' }
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    const fail = status => res.writeHead(status).end()
    if ('http://' + req.headers.host !== origin) return fail(403)
    if (req.method === 'GET' && req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
    if (req.method !== 'POST' || req.url !== '/step' || req.headers.origin !== origin ||
        req.headers['x-deploypop'] !== key || req.headers['content-type'] !== 'application/json') return fail(403)
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        chunks.push(chunk)
        size += chunk.length
        if (size > (state.kind === 'publish' ? 65536 : 2048)) return fail(413)
      }
      const { id, value, settings } = JSON.parse(Buffer.concat(chunks).toString())
      if (id !== undefined) {
        if (!pending || id !== state.id) return fail(409)
        if (value !== null && (typeof value !== 'string' ||
            (state.kind === 'publish' && value !== 'publish') ||
            (state.kind === 'code' && !/^(?:[0-9]{8}|r)$/.test(value)) ||
            (state.kind === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value)))) return fail(400)
        if (value === 'publish' && state.review?.settings?.length &&
            (!Array.isArray(settings) || settings.length !== state.review.settings.length)) return fail(400)
        const task = pending
        pending = undefined
        const publish = state.kind === 'publish'
        state = { kind: 'busy', publishing: publish && value !== null }
        if (value === null) task.reject(cancelled)
        else task.resolve(publish ? { settings } : value)
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(state), finish)
    } catch { fail(400) }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  let launched = false
  return {
    progress(progress) {
      if (!pending) state = { kind: 'busy', publishing: true, progress }
    },
    async ask(kind, question, lines, review) {
      if (!launched) {
        try { await open(origin + '/#' + key) }
        catch { throw new Notice('无法打开本机浏览器。请在有桌面浏览器的电脑上重试。') }
        launched = true
      }
      state = { id: ++counter, kind, question, lines: [...lines], review }
      let timer
      try {
        return await new Promise((resolve, reject) => {
          pending = { resolve, reject }
          timer = setTimeout(() => { pending = undefined; reject(timeout) }, limit)
        })
      } finally { clearTimeout(timer) }
    },
    async close(result) {
      if (launched) {
        state = { kind: 'done', result }
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 1800)
          finish = () => { clearTimeout(timer); resolve() }
        })
      }
      server.close()
      server.closeAllConnections()
    }
  }
}

export async function runAgent(args, io = {}) {
  let selections, ui, verified, failure, result, review, progress
  const lines = []
  try {
    const params = [...args]
    const at = params.indexOf('--runtime')
    if ((at >= 0 && !runtimes.includes(params.splice(at, 2)[1])) ||
        params.length > 1 || params[0]?.startsWith('-')) throw new Notice('deploypop agent [directory] [--runtime ' + runtimes.join('|') + ']')
    const vault = io.vault ?? await keyring()
    // Never switch an existing private deployment to hosted publishing.
    const saved = credentials(vault)
    if (saved && saved.origin !== managed) throw new Notice('当前会话使用其他服务。AI 发布仅支持 DeployPop 托管服务，请使用原服务的终端流程。')
    await project(['deploy', ...args, '--api', managed], {
      ...io, vault, print: line => lines.push(safe(line)),
      chooseSettings: () => selections,
      review: value => { review = value },
      progress: value => {
        progress = value
        ui?.progress(value)
      },
      verified: value => { verified = value },
      failure: code => { if (/^[A-Z_]{1,60}$/.test(code)) failure = code },
      async ask(question, hidden, kind) {
        if (!['email','code','publish'].includes(kind))
          throw new Notice('本项目需要单独确认数据迁移。请在终端核对数据和附件后发布。')
        ui ??= await browser(io.open ?? launch, io.timeout ?? 5 * 60 * 1000)
        const response = await ui.ask(kind, question, lines, review)
        if (kind !== 'publish') return response
        selections = response.settings
        return 'y'
      }
    })
    if (!verified) result = { status: 'unverified', next_action: 'status', message: '请查询发布状态，暂时不要分享。' }
    else if (verified.audit.status === 'pass') result = { status: 'verified', ...verified }
    else result = {
      status: 'needs_review', audit: verified.audit, repair: verified.repair,
      message: '网页已上线，首页检查未通过或未完成。请查看诊断，使用 deploypop status 复查，无需重复发布。'
    }
  } catch (err) {
    const status = err.releaseStatus || (err === cancelled ? 'cancelled' : err === timeout ? 'expired' :
      err instanceof PreviewError ? 'preview_failed' : 'failed')
    const message = err instanceof Notice || err instanceof PreviewError ? safe(err.message) :
      '请检查项目目录、系统凭据库和本机浏览器。'
    result = { status, message, code: failure, httpStatus: err.status }
    if (!failure && !err.releaseStatus && (err.checkStatus || (progress && err.retryable))) {
      result = { status: 'unverified', phase: progress?.phase, version: progress?.version,
        next_action: 'status', message: '暂未核对本次结果。请先用 deploypop status 查询原任务，不要重复上传。' }
    }
  } finally {
    await ui?.close(result)
  }
  return result
}

export async function agentCommand(args) {
  const result = await runAgent(args)
  console.log(JSON.stringify(result))
  if (result.status !== 'verified') process.exitCode = 1
}
