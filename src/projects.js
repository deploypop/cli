import { selectNative, sendNative } from './native.js'
import { choices, plan, promptSettings } from './settings.js'
import { runtimes, pluginFor } from './plugins.js'
import { auditSite, incomplete } from './health/browser.mjs'
import { repairText } from './health/diagnostics.mjs'
import { migration } from './migration.js'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, openSync, writeFileSync, readFileSync, renameSync, realpathSync, statSync, closeSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { verifyShare } from './share.js'
import { managed, Notice, keyring, quotaMessages, request, runAuth, safe, terminal } from './auth.js'
import { dataSummary } from './data.js'
import { snapshot, PreviewError } from './preview.js'

export const projectHelp = `deploypop agent [directory] [--runtime ${runtimes.join('|')}]  (本机浏览器确认，输出 JSON)
deploypop deploy [directory] [--runtime ${runtimes.join('|')}] [--empty] [--local | --api https://HOST]
deploypop list
deploypop link [directory] --app APP_ID
deploypop unlink [directory]
deploypop status [directory]
deploypop logs [directory]
deploypop history [directory]
deploypop rollback VERSION [directory]`

const validID = value => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
const yes = answer => /^(yes|y|是)$/i.test(answer)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

function parse([cmd, ...args]) {
  const options = { cmd, login: ['login'] }
  if (cmd === 'rollback') {
    if (!/^v?[1-9][0-9]{0,8}$/.test(args[0])) throw new Notice(projectHelp)
    options.ordinal = Number(args.shift().replace(/^v/, ''))
  }
  while (args.length) {
    const arg = args.shift()
    if (arg === '--runtime' && cmd === 'deploy' && !options.runtime && runtimes.includes(args[0]))
      options.runtime = args.shift()
    else if (arg === '--empty' && cmd === 'deploy' && !options.empty) options.empty = true
    else if (arg === '--app' && cmd === 'link' && !options.app && validID(args[0])) options.app = args.shift()
    else if (arg === '--local' && options.login.length === 1) options.login.push(arg)
    else if (arg === '--api' && args[0] && options.login.length === 1) options.login.push(arg, args.shift())
    else if (!arg.startsWith('-') && cmd !== 'list' && !options.dir) options.dir = arg
    else throw new Notice(projectHelp)
  }
  if (cmd === 'link' && !options.app) throw new Notice(projectHelp)
  return options
}

function localPath(dir, root) {
  return join(dir, createHash('sha256').update(root).digest('hex') + '.json')
}

function binding(dir, root, me, origin) {
  const path = localPath(dir, root)
  const owner = { origin, user: me.user_id, workspace: me.workspace_id }
  const st = statSync(root, { bigint: true })
  const folder = st.dev + '-' + st.ino
  let state = { ...owner, folder }
  try {
    state = JSON.parse(readFileSync(path, 'utf8'))
    if (Object.keys(owner).some(k => state[k] !== owner[k]))
      throw new Notice('该目录属于另一个账号或服务，已停止。请切回原账号或执行 deploypop unlink 解除本机绑定。')
    if (state.app && !validID(state.app)) throw new Notice('绑定记录格式错误。')
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  function save() {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx', flush: true })
    renameSync(tmp, path)
  }
  return { state, save, folder, path }
}

function validQuota(q) {
  return q && ['static', 'static_limit', 'backend', 'backend_limit', 'apps', 'app_limit']
    .every(k => Number.isSafeInteger(q[k]) && q[k] >= 0)
}

function goFailure(release, runtime) {
  if (runtime !== 'go') return
  switch (release.error_code) {
    case 'DEPENDENCY_FAILED':
      return 'Go 依赖准备失败。请核对 go.mod 和 go.sum 中的公开模块及固定版本，运行 go mod verify。检查模块代理可达性，不支持私有模块或 replace。'
    case 'BUILD_FAILED': {
      const hint = release.downloads === 0 && release.cache_hits === 0
        ? '下载和缓存命中均为 0。若有外部模块，请核对 go.sum 和构建机的模块代理或预置依赖。'
        : ''
      return 'Go 构建失败。' + hint + '请检查 Go 版本和 main.go 入口，在 CGO_ENABLED=0 下运行 go build -mod=readonly ./... 查看编译错误。'
    }
    case 'BUILD_TIMEOUT':
      return 'Go 构建超时。请检查模块下载和编译耗时，先用 deploypop status 核对结果。'
    case 'OUTPUT_INVALID':
      return 'Go 构建产物无效。请核对 main 包和可执行入口，确认禁用 CGO 后仍可编译。'
    case 'START_FAILED':
      return 'Go 服务启动失败。请检查启动错误，并监听所有接口上 PORT 指定的端口。'
  }
}

const stages = {
    registering: '正在登记本次版本。',
    waiting_upload: '尚未收到文件，等待上传。',
    uploading: '正在上传或核对收件回执。',
    checking: '正在核对公网地址与版本。',
    inspecting: '正在检查桌面和手机首页。',
    cancelled: '本次发布已取消，不会自动重试。',
    expired: '上传已过期，请先核对发布记录。',
    queued: '源码已校验，构建已排队，尚未上线。',
    building: '正在隔离构建。',
    built: '镜像已交付，等待部署，尚未上线。',
    deploying: '正在启动候选版本。',
    verifying: '正在验收候选版本和原地址。',
    verified: '已通过发布验收。',
    failed: '发布失败'
}

function summary(release, print, compact = false) {
  const phase = Object.hasOwn(stages, release.status) ? stages[release.status] : '暂时无法确认状态，请查询原记录。'
  print('v' + release.ordinal + ' · ' + phase + (release.status === 'failed' ? ' · ' + safe(release.error_code || 'UNKNOWN') : ''))
  if (release.next_action === 'poll') {
    const start = Date.parse(release.created_at)
    const elapsed = Number.isFinite(start) ? '已等待 ' + Math.max(0, Math.floor((Date.now() - start) / 1000)) + ' 秒。' : ''
    print(elapsed + '可用 deploypop status 查询原任务，无需重新上传。')
  }
  if (compact) return
  if (release.source_received_at) print('文件已收齐 · ' + safe(new Date(release.source_received_at).toLocaleString()))
  if (release.image_digest) print('镜像 ' + safe(release.image_digest))
  if (release.build_ms) print('构建耗时 ' + release.build_ms + ' ms · 依赖缓存命中 ' + release.cache_hits + ' · 下载 ' + release.downloads)
  if (release.restored_from) print('恢复来源 v' + release.restored_from)
  if (release.verified_ordinal && release.url) {
    const label = release.verified_release_id === release.release_id ? '访问地址 ' : '最近验收通过 v' + release.verified_ordinal + ' · '
    print(label + safe(release.url))
  }
  print('发布 ID ' + safe(release.release_id))
}

function runtimeSummary(result, print) {
  if (result.state === 'running' && !Number.isFinite(Date.parse(result.observed_at)))
    result = { ...result, state: 'unknown' }
  const state = ({
    running: '在线，原地址和版本核对通过',
    unhealthy: '当前检查未通过，平台会继续检查',
    unknown: '暂无近期观测，无法确认在线状态',
    unpublished: '尚无验收通过的版本',
    stopped: '已停止',
    sleeping: '休眠中'
  })[result.state] || '状态未知'
  const at = value => safe(new Date(value).toLocaleString())
  print('运行状态' + (result.ordinal ? ' v' + result.ordinal : '') + ' · ' + state +
    (result.observed_at ? ' · ' + at(result.observed_at) : ''))
  if (!result.reason) return
  const exit = /^PROCESS_EXIT_(-?\d+)$/.exec(result.reason)
  const reason = exit ? '程序退出，退出码 ' + exit[1] : ({
    NODE_UNAVAILABLE: '运行节点暂时不可用',
    TASK_REPLACED: '运行实例发生更换',
    TASK_UNAVAILABLE: '运行实例未就绪',
    GATEWAY_NETWORK: '网关连接应用网络失败',
    GATEWAY_UNAVAILABLE: '网关暂时不可用',
    GATEWAY_RESTARTED: '网关已重启',
    HTTP_CHECK_FAILED: '原地址响应或版本检查未通过',
    BINDING_CHANGED: '运行目标校验未通过'
  })[result.reason] || safe(result.reason)
  print('最近异常 · ' + reason + (result.incident_at ? ' · ' + at(result.incident_at) : ''))
  if (result.recovered_at) print('恢复确认 · ' + at(result.recovered_at))
}

function unconfirmed(message) {
  return Object.assign(new Notice(message), { checkStatus: true })
}

// Reconcile an uncertain PUT only with reads. Never resend the body here.
async function deliver(call, release, zip, pause) {
  const path = 'releases/' + release.release_id
  const expected = release
  for (let i = 0; i < 3; i++) {
    if (release.status === 'waiting_upload' && i === 0) {
      if (release.source_received_at) throw unconfirmed('收件状态不一致，请用 deploypop status 核对，勿重复上传。')
      try { return await call('PUT', path + '/source', zip) }
      catch (err) { if (!err.retryable && err.status !== 409) throw err }
    } else if (!['uploading', 'waiting_upload'].includes(release.status)) return release
    await pause(250 * (i + 1))
    release = await call('GET', path)
    if (release.release_id !== expected.release_id || release.app_id !== expected.app_id || release.source_sha256 !== expected.source_sha256)
      throw new Notice('收件回执与目标不一致，请用 deploypop status 核对。')
  }
  if (['uploading', 'waiting_upload'].includes(release.status))
    throw unconfirmed('上传尚未确认，请先用 deploypop status 查询原任务。')
  return release
}

export async function project(args, io) {
  const { cmd, dir, app, runtime, login, ordinal, empty } = parse(args)
  const { ask, print, send = request } = io
  let started
  function progress(phase, release) {
    if (!Object.hasOwn(stages, phase)) return
    started ??= Date.now()
    if (Number.isFinite(Date.parse(release?.created_at))) started = Date.parse(release.created_at)
    io.progress?.({ phase, message: stages[phase], started,
      version: Number.isSafeInteger(release?.ordinal) ? release.ordinal : undefined })
  }
  const root = cmd === 'list' ? null : realpathSync(dir || '.')
  const db = io.dir || join(homedir(), '.deploypop', 'projects')
  if (cmd === 'unlink') {
    const path = localPath(db, root)
    return locked(db, path, async () => {
      if (!yes(await ask('仅解除 ' + JSON.stringify(root) + ' 的本机绑定？服务端应用将保留 [y/N] '))) return print('已取消。')
      try { unlinkSync(path) } catch (err) { if (err.code !== 'ENOENT') throw err }
      print('本机绑定已解除。')
    })
  }
  let snap
  if (cmd === 'deploy') {
    try { snap = snapshot(root, runtime) }
    catch (err) {
      if (err.data) for (const line of dataSummary(err.data)) print(line)
      throw err
    }
    print('项目 ' + JSON.stringify(root) + ' · ' + snap.runtime)
    for (const file of snap.files) print('  + ' + JSON.stringify(file))
    for (const skip of snap.omitted) print('  - ' + JSON.stringify(skip.path) + ' · ' + skip.reason)
    print(snap.files.length + ' 个文件，' + snap.bytes + ' 字节，ZIP ' + snap.zip.length + ' 字节。')
    for (const warning of snap.warnings) print(warning)
    for (const line of dataSummary(snap.data)) print(line)
    print('请检查清单，自动扫描可能遗漏写在源码中的凭据。')
  }
  const { origin, token, me } = await runAuth(login, io)
  const quota = validQuota(me.app_quota) ? me.app_quota : null
  if (quota && ['deploy', 'status', 'list', 'rollback'].includes(cmd)) {
    print('已用名额 · 静态（含 Vite）' + quota.static + '/' + quota.static_limit +
      ' · 后端（含无数据库应用）' + quota.backend + '/' + quota.backend_limit +
      ' · 应用总数 ' + quota.apps + '/' + quota.app_limit)
  }
  async function report(result) {
    if (cmd === 'status' && result.status === 'failed') {
      const hint = goFailure(result, result.runtime)
      if (hint) print(hint)
    }
    if (origin !== managed) return summary(result, print)
    summary({ ...result, url: undefined }, print)
    const current = result.status === 'verified' && result.verified_release_id === result.release_id
    if (!current && !validID(result.verified_release_id)) return
    try {
      const live = current ? result : await call('GET', 'releases/' + result.verified_release_id)
      if (live.app_id !== state.app || live.release_id !== result.verified_release_id || live.status !== 'verified')
        throw new Notice('当前版本已变化，请用 deploypop status 复查。')
      if (current) progress('checking', live)
      print('正在从本机核对公网 HTTPS 和发布版本…')
      const url = await verifyShare(live, io.getPublic, io.wait)
      if (!current) return print('上次成功版本 v' + live.ordinal + ' · ' + url)
      progress('inspecting', live)
      print('正在以未登录访客身份检查桌面和手机首页…')
      const audit = await (io.auditSite ?? auditSite)(live).catch(() => incomplete())
      if (audit.status === 'changed') throw new Notice('检查期间版本已变化，请用 deploypop status 重新核对。')
      await verifyShare(live, io.getPublic, io.wait)
      if (audit.status === 'pass') {
        print('桌面和手机首页检查通过。按钮和业务流程请另行验证。')
        print('可分享 ' + url)
      } else {
        print('已上线，' + (audit.status === 'issues' ? '发现页面异常' : '浏览器检查未完成') + '。请先复核，运行 deploypop status 可重新检查。')
        print(repairText(audit.issues))
        print('检查地址 ' + url)
      }
      io.verified?.({ url, version: live.ordinal, audit,
        ...(audit.status === 'pass' ? {} : { repair: repairText(audit.issues) }) })
    } catch (err) {
      if (current) throw err
      print('先前版本的公网地址暂未核对通过。')
    }
  }
  const call = async (method, path, body, key) => {
    try { return await send(origin, method, path, body, token, key) }
    catch (err) {
      if ((key || method === 'GET') && err.retryable) {
        await (io.wait || wait)(500)
        return send(origin, method, path, body, token, key)
      }
      throw err
    }
  }
  if (cmd === 'list') {
    const apps = await call('GET', 'apps')
    for (const a of apps) print(a.app_id + '  ' + safe(a.name) +
      (quota && !a.latest_release_id && !a.verified_release_id && !a.active_release_id ? ' · 尚未登记版本' : ''))
    if (!apps.length) print('当前工作区还没有应用。')
    return
  }
  const { state, save, folder, path } = binding(db, root, me, origin)
  if (state.folder !== folder && cmd !== 'link') throw new Notice('此路径的目录已更换，请先用 link 明确绑定目标。')
  if (cmd === 'history') {
    if (!state.app) throw new Notice('本目录还没有绑定应用。')
    const rows = await call('GET', 'apps/' + state.app + '/releases')
    for (const r of rows) print('v' + r.ordinal + ' · ' + safe(r.status) +
      (r.restored_from ? ' · 恢复自 v' + r.restored_from : '') + (r.current ? ' · 最近验收通过' : ''))
    if (!rows.length) print('暂无发布记录。')
    return
  }
  if (cmd === 'logs') {
    if (!state.app) throw new Notice('本目录还没有绑定应用。')
    const data = await call('GET', 'apps/' + state.app + '/logs')
    runtimeSummary(data, print)
    if (!data.logs_at) return print('尚未收到运行日志。')
    print('运行日志 · 采集于 ' + safe(new Date(data.logs_at).toLocaleString()))
    if (!data.lines?.length) return print('最近 24 小时内没有日志。')
    for (const line of data.lines) print('  │ ' + safe(line))
    return
  }
  if (cmd === 'status') {
    if (!state.app) throw new Notice('本目录还没有绑定应用。')
    const a = await call('GET', 'apps/' + state.app)
    print(safe(a.name) + ' · ' + a.app_id)
    if (a.migration_blocked) print('首次迁移中断，目标已隔离。请保留源库和失败目标，核对后用全新应用重试。')
    if (a.attachment_dir) print('持久化附件目录 ' + safe(a.attachment_dir) + '/')
    if (a.database_engine) print('已预留业务库 · ' + safe(a.database_engine))
    if (a.sqlite_file) print('持久化目录 data/ · SQLite ' + safe(a.sqlite_file))
    if (a.app_id !== state.app) throw new Notice('应用响应不一致。')
    const id = a.active_release_id || a.latest_release_id || state.pending?.id || state.tracking?.id || state.last || a.verified_release_id
    if (id) {
      const result = await call('GET', 'releases/' + id)
      if (!validID(id) || result.release_id !== id || (result.app_id && result.app_id !== state.app))
        throw new Notice('发布目标不一致。')
      if (a.latest_release_id && a.latest_release_id !== id) print('另有更新的发布记录，请用 deploypop history 核对。')
      await report(result)
    }
    else print('当前无进行中的发布。')
    if (a.verified_release_id) {
      const runtime = await call('GET', 'apps/' + state.app + '/runtime')
      runtimeSummary(runtime, print)
      if (runtime.reason) print('查看运行日志请用 deploypop logs。')
    }
    return
  }
  return locked(db, path, async () => {
    const fresh = binding(db, root, me, origin)
    if (JSON.stringify(fresh.state) !== JSON.stringify(state) || fresh.folder !== folder)
      throw new Notice('目录或绑定已变化，请重新执行命令。')
    const target = app || state.app
    let a = target && await call('GET', 'apps/' + target)
    if (target && a?.app_id !== target) throw new Notice('目标应用不一致，已停止。')
    if (cmd === 'rollback') {
      if (!a?.verified_release_id) throw new Notice('本目录还没有可恢复的已验收应用。')
      if (a.active_release_id) throw new Notice('应用仍在发布，请等待结束后再回滚。')
      print('服务 ' + origin + ' · ' + safe(a.name) + ' · ' + a.app_id)
      if (!yes(await ask('确认从 v' + ordinal + ' 恢复代码？沿用现有数据，启动脚本可能修改数据 [y/N] '))) return print('已取消。')
      if (state.restore?.ordinal !== ordinal || state.restore.current !== a.verified_release_id) {
        state.restore = { ordinal, current: a.verified_release_id, key: randomUUID() }
        save()
      }
      const result = await call('POST', 'apps/' + a.app_id + '/rollbacks',
        { ordinal, verified_release_id: state.restore.current }, state.restore.key)
      if (result.app_id !== a.app_id || !validID(result.release_id) || result.restored_from !== ordinal)
        throw new Notice('恢复目标不一致，请用 deploypop status 核对。')
      delete state.restore
      delete state.pending
      return follow(result)
    }
    const name = state.name || basename(root)
    print('服务 ' + origin + ' · ' + (a ? safe(a.name) + ' · ' + a.app_id : '新建 ' + safe(name)))
    if (cmd === 'link') {
      if (!yes(await ask('将本目录绑定到该应用？不会上传文件 [y/N] '))) return print('已取消。')
      Object.assign(state, { folder, app: a.app_id, pending: undefined, tracking: undefined, last: undefined, restore: undefined })
      save()
      return print('绑定完成。')
    }
    // A lost creation response may already refer to the last app. Replay
    // its key. The server checks the actual release plan under a lock.
    if (!a && !state.createKey && quota) {
      const bucket = pluginFor(snap.runtime).kind === 'web' ? 'backend' : 'static'
      if (quota[bucket] >= quota[bucket + '_limit']) throw new Notice(quotaMessages.get(bucket + '_app_limit'))
      if (quota.apps >= quota.app_limit) throw new Notice(quotaMessages.get('app_limit'))
    }
    if (a?.migration_blocked)
      throw new Notice('首次迁移中断，目标已隔离。核对后可用 deploypop unlink 解除本机绑定，再向新应用发布。')
    // Only follow our own unfinished operation. Never infer ownership from a ZIP
    // hash. Configuration and migration changes require a fresh explicit review.
    // CLI 0.6.0 removed pending on receipt and kept only last. Never infer
    // ownership from the ZIP alone or let an upgrade replace that active job.
    if (a && !state.pending && !state.tracking && validID(state.last) &&
        (a.active_release_id === state.last || (!a.active_release_id &&
          !state.bindingVersion && snap.runtime === 'static' && a.latest_release_id === state.last &&
          a.verified_release_id === state.last)) && !empty) {
      const active = await call('GET', 'releases/' + state.last)
      if (active.app_id !== a.app_id || active.release_id !== state.last)
        throw new Notice('旧版发布记录与目标不符，请核对原任务。')
      if (active.source_sha256 === snap.digest && active.runtime === snap.runtime) {
        if (['waiting_upload','uploading'].includes(active.status))
          throw unconfirmed('原任务收件待确认，请查询原发布记录。')
        print('已找回旧版 CLI 的任务，只查询进度。')
        return follow(active, { app: a.app_id, id: state.last, sha: snap.digest, runtime: snap.runtime,
          engine: active.database_engine, sqlite: active.sqlite_file, migration: active.migration_sha256,
          configured: active.runtime_configured })
      }
    }
    const prior = state.pending || state.tracking
    if (a && validID(prior?.id) && prior.app === a.app_id && prior.sha === snap.digest &&
        (prior.id === a.latest_release_id || prior.id === a.active_release_id || prior.id === state.pending?.id) &&
        prior.runtime === snap.runtime && prior.engine === snap.data.database_engine &&
        prior.sqlite === snap.data.sqlite_file && !empty &&
        (!a.latest_release_id || a.latest_release_id === prior.id) &&
        (!a.active_release_id || a.active_release_id === prior.id)) {
      const known = await call('GET', 'releases/' + prior.id)
      if (known.release_id !== prior.id || known.app_id !== a.app_id || known.source_sha256 !== prior.sha ||
          known.migration_sha256 !== prior.migration || known.runtime && known.runtime !== prior.runtime)
        throw new Notice('原任务与本机记录不一致，已停止。')
      if (known.status !== 'waiting_upload' && known.status !== 'uploading') {
        print('找回上次发布，只查询原任务。本次没有上传或修改配置。')
        if (!['failed','expired','cancelled'].includes(known.status) &&
            (prior.configured || prior.migration || choices(snap, a).length)) {
          summary({ ...known, url: undefined }, print)
          if (known.status === 'verified') {
            delete state.pending
            delete state.tracking
            save()
          }
          throw unconfirmed('已查询上次含配置或数据的发布。请用 deploypop status 核对原任务，新的配置或迁移需要另行确认。')
        }
        return follow(known, prior)
      }
      if (prior.nativeAttempt || known.status === 'uploading' || known.source_received_at || !state.pending)
        throw unconfirmed('正在核对原任务收件状态，请用 deploypop status 查询，勿重复提交。')
    }
    if (a?.attachment_dir) print('复用当前附件卷 ' + safe(a.attachment_dir) + '/，不重新导入。')
    if (a?.database_engine && a.database_engine !== snap.data.database_engine)
      throw new Notice('本应用已有业务库，本次没有识别到相同的数据库类型和连接变量。原库保留，请核对项目。')
    if (a?.sqlite_file && a.sqlite_file !== snap.data.sqlite_file)
      throw new Notice('本应用已有数据绑定，本次未识别到相同的 SQLite 文件。请核对目录和文件名，原卷保留。')
    if (origin === managed) print('上线后任何人都能访问应用，域名会进入公开证书日志。请确认页面和公开接口不会泄露数据。')
    const initial = !a?.verified_release_id && !a?.database_engine && !a?.sqlite_file
    if (empty && !initial) throw new Notice('已有绑定不能使用 --empty，原数据保留。')
    if (empty) print('已明确跳过本机数据和附件。不会清除已有数据。')
    const transfer = initial && !empty ? await migration(root, snap, io) : undefined
    if (transfer === false) return print('已取消，未上传。')
    if (state.pending?.migration && !transfer && initial && !empty) throw new Notice('上次迁移待确认，请先核对 deploypop status。')
    const resumed = state.pending && state.pending.migration === transfer?.digest && state.pending.sha === snap.digest && state.pending.runtime === snap.runtime && state.pending.sqlite === snap.data.sqlite_file && state.pending.engine === snap.data.database_engine
    if (a?.active_release_id) {
      if (!['queued', 'uploading', 'built'].includes(a.active_status)) throw new Notice('已有构建正在执行，请稍后重试。')
      print('当前有未完成的发布 ' + a.active_release_id + (resumed ? '，将核对上次请求。' : '，新提交会替换尚未领取的任务。'))
    }
    const question = transfer ? '确认向上述服务上传源码及迁移包？上线后应用可读取这些数据 [y/N] ' : snap.data.status === 'ambiguous'
      ? '数据库类型有歧义，平台不会自动选择。确认按清单上传并继续发布？[y/N] '
      : '确认上传以上文件？[y/N] '
    const settings = choices(snap, a)
    let answers
    if (settings.length && !io.chooseSettings) {
      print('配置将单独传给运行中的应用。请只向可信应用提供必要的凭证，不要把密码发给 AI。')
      answers = await promptSettings(settings, ask)
    }
    io.review?.({
      settings,
      name: safe(a?.name || name), updating: Boolean(a), account: safe(me.email),
      count: snap.files.length, runtime: snap.runtime, files: snap.files, skipped: snap.skipped,
      warnings: [...(quota ? ['免费名额已用 · 静态 ' + quota.static + '/' + quota.static_limit + ' · 后端 ' + quota.backend + '/' + quota.backend_limit] : []), ...snap.warnings, ...dataSummary(snap.data).slice(1),
        ...(a?.active_release_id ? ['当前有未完成的发布，请先核对任务详情。'] : [])]
    })
    if (!yes(await ask(question, false, 'publish'))) return print('已取消，未上传。')
    const check = snapshot(root, runtime)
    if (check.digest !== snap.digest || check.runtime !== snap.runtime || JSON.stringify(check.data) !== JSON.stringify(snap.data))
      throw new Notice('确认期间项目文件发生变化，请重新预览。')
    const config = plan(settings, io.chooseSettings?.() ?? answers, snap, check, a)
    if (config && !origin.startsWith('https://') && !origin.startsWith('http://127.0.0.1:'))
      throw new Notice('应用配置需要安全连接。')
    if (config) {
      let supported
      try { supported = (await call('GET','runtime-config')).runtime_import === true }
      catch (err) { if (err.status !== 404) throw err }
      if (!supported) throw new Notice('当前服务还不能保存应用配置，已暂停发布。源码和配置都未上传。请保留登录和数据功能，不要将密钥写进网页。')
    }
    // Keep the original account, review, ZIP, idempotency keys and launch
    // protocol. An existing operation finishes on its old path. No update I/O
    // during local preview, cancellation, status or private API operations.
    const eligible = snap.runtime === 'static' && !config && !transfer && !resumed &&
      !empty && !a?.database_engine && !a?.sqlite_file && !a?.attachment_dir &&
      (origin === managed || origin === 'http://127.0.0.1:8080')
    let native, legacy = false
    if (eligible && (io.selectNative || !io.send)) {
      try {
        const caps = await call('GET','publish-capabilities').catch(error => {
          if (error.status !== 404 || origin !== managed || process.env.DEPLOYPOP_NATIVE_CHANNEL !== 'pilot') throw error
          legacy = true
        })
        if (legacy || (caps.rules_version === 1 && caps.plugins?.static && caps.transports?.includes('zip')))
          native = await (io.selectNative || selectNative)()
      } catch { /* Legacy servers and offline setup retain JS. */ }
    }
    progress('registering')
    if (!a) {
      if (!state.createKey) {
        state.createKey = randomUUID()
        // Keep the original request shape across retries and CLI upgrades.
        if (origin === managed && quota) state.createRuntime = snap.runtime
      }
      state.name = name
      save()
      const create = state.createRuntime ? { name, runtime: state.createRuntime } : { name }
      try {
        a = await call('POST', 'apps', create, state.createKey)
      } catch (err) {
        if (err.status === 429) {
          delete state.createKey
          delete state.createRuntime
          save()
        }
        throw err
      }
      if (!validID(a.app_id)) throw new Notice('应用响应无效。')
      state.app = a.app_id
      save()
    }
    if (!resumed) {
      delete state.tracking
      state.pending = { migration: transfer?.digest, key: randomUUID(), sha: snap.digest, runtime: snap.runtime, sqlite: snap.data.sqlite_file, engine: snap.data.database_engine, replace: a.active_release_id }
      save()
    }
    const pending = state.pending
    let result
    try {
      result = await call('POST', 'apps/' + a.app_id + '/releases', {
        ...(config ? { runtime_config: config } : {}),
        ...(transfer ? { migration_sha256: transfer.digest } : {}),
        ...(snap.data.database_engine ? { database_engine: snap.data.database_engine } : {}),
        ...(snap.data.sqlite_file ? { sqlite_file: snap.data.sqlite_file } : {}),
        runtime: snap.runtime, source_sha256: snap.digest, size_bytes: snap.zip.length,
        replace_release_id: pending.replace
      }, pending.key)
      if (config && !result.runtime_configured) throw new Notice('当前服务尚未确认应用配置，已停止上传源码。')
      if (result.sqlite_file !== snap.data.sqlite_file || result.database_engine !== snap.data.database_engine) throw new Notice('服务端未确认数据绑定，请核对平台版本和应用。未上传源码。')
      if (!validID(result.release_id) || result.app_id !== a.app_id || result.source_sha256 !== snap.digest)
        throw new Notice('发布目标或内容不一致，已停止。')
      const expected = result.release_id
      if (result.migration_sha256 !== transfer?.digest) throw new Notice('服务端未确认迁移，已停止上传。')
      if (pending.id && pending.id !== expected) throw new Notice('登记的发布编号已变化，已停止。')
      Object.assign(pending, { app: a.app_id, id: expected, configured: Boolean(config) })
      save()
      if (transfer && !result.migration_received) {
        if (!result.publisher_enabled || result.status !== 'waiting_upload') throw new Notice('服务器未就绪，未上传迁移包。')
        let receipt
        try { receipt = await call('PUT', 'releases/' + expected + '/migration', transfer.body) }
        catch (err) {
          if (!err.retryable) throw err
          receipt = await call('GET', 'releases/' + expected)
        }
        if (!receipt.migration_received || receipt.release_id !== expected || receipt.app_id !== a.app_id ||
            receipt.migration_sha256 !== transfer.digest) throw new Notice('迁移包回执不一致，已停止。')
      }
      if (['waiting_upload','uploading'].includes(result.status)) progress('uploading', result)
      if (native && result.status === 'waiting_upload' && !result.source_received_at) {
        // Persist before writing to the child. A crash after PUT must never
        // fall back to a second uploader, even after the next CLI upgrade.
        pending.nativeAttempt = native.version
        save()
        try {
          result = await sendNative(native, { origin, token, legacy, release: result, zip: snap.zip })
        } catch {
          try { result = await call('GET', 'releases/' + expected) }
          catch { throw unconfirmed('发布进度暂不可用，请用 deploypop status 查询原任务。') }
        }
        const accepted = legacy && ['queued','building','built','deploying','verifying','verified'].includes(result.status)
        if (['uploading','waiting_upload'].includes(result.status) || !(result.source_received_at || accepted))
          throw unconfirmed('收件未确认，请用 deploypop status 查询原任务，勿重复提交。')
      } else {
        if (pending.nativeAttempt) throw unconfirmed('请用 deploypop status 查询原任务，勿重复提交。')
        result = await deliver(call, result, snap.zip, io.wait || wait)
      }
      if (result.release_id !== expected || result.app_id !== a.app_id || result.source_sha256 !== snap.digest)
        throw new Notice('上传结果与目标不一致，请用 deploypop status 核对。')
    } catch (err) {
      if (err.status === 410 && pending.id) {
        state.last = pending.id
        delete state.pending
        save()
        throw Object.assign(new Notice(stages.expired), { releaseStatus: 'expired' })
      }
      if (!pending.id && [409, 410].includes(err.status)) { delete state.pending; save() }
      throw err
    }
    return follow(result, pending)

    async function follow(result, record) {
      const publish = result.publisher_enabled
      state.last = result.release_id
      state.bindingVersion = 1
      state.tracking = record
      delete state.pending
      save()
      print('应用 ' + a.app_id)
      const polling = result.publisher_enabled
        ? ['queued', 'building', 'built', 'deploying', 'verifying']
        : ['queued', 'building']
      if ((result.build_enabled || result.publisher_enabled) && polling.includes(result.status)) {
        print('已提交，可用 deploypop status 查询进度。')
        const until = Date.now() + 14 * 60 * 1000
        let phase, failures = 0
        while (polling.includes(result.status) && Date.now() < until) {
          if (phase !== result.status) {
            progress(result.status, result)
            summary(origin === managed ? { ...result, url: undefined } : result, print, Boolean(phase))
          }
          phase = result.status
          await (io.wait || wait)(2000)
          try {
            result = await call('GET', 'releases/' + state.last)
            failures = 0
          } catch (err) {
            if (!err.retryable) throw err
            if (++failures >= 3) throw unconfirmed('已提交，暂时查不到发布结果。请用 deploypop status 查询，不需要重复上传。')
            print('状态查询中断，正在重试。')
            continue
          }
          if (result.release_id !== state.last || result.app_id !== state.app)
            throw new Notice('发布目标不一致，请用 deploypop status 核对。')
        }
      }
      if (publish && result.status === 'verified' &&
          (result.verified_release_id !== result.release_id || !result.url || !result.image_digest))
        throw new Notice('本次版本与最新验收记录不一致，请用 deploypop status 核对。')
      await report(result)
      if (['verified','failed','cancelled','expired'].includes(result.status)) {
        delete state.tracking
        save()
      }
      if (result.status === 'cancelled' || result.status === 'expired')
        throw Object.assign(new Notice(stages[result.status]), { releaseStatus: result.status })
      if (result.status === 'verified' && result.migration_received)
        print('启动前已完成首次迁移和内容校验。请核对应用启动后的业务记录及附件。')
      if (result.status === 'verified' && result.database_engine)
        print('已绑定独立业务库 · ' + safe(result.database_engine) + '。请核对业务表和读写。')
      if (result.status === 'verified' && result.sqlite_file)
        print('已绑定 SQLite 和 data/ 持久卷。仅回滚代码不会回退数据。')
      if (result.status === 'failed') {
        io.failure?.(result.error_code)
        const goHint = goFailure(result, snap?.runtime ?? result.runtime)
        if (goHint) throw new Notice(goHint)
        const advice = {
          MIGRATION_FAILED: '迁移或内容校验未通过，原数据保留。请核对源库和附件，勿向部分导入的库重复写入。',
          DATABASE_FAILED: '业务库未通过连接检查，请核对数据库实例、原卷及凭据绑定。不要删除原库。',
          STORAGE_FAILED: '无法安全挂载或初始化应用数据，请检查原卷与运行节点。请勿删除原卷。',
          START_FAILED: '候选版本启动失败，请检查启动命令和 PORT。',
          VERIFY_FAILED: '原地址验收未通过，请用 deploypop status 查询。',
          PUBLISH_FAILED: '发布器未能确认调度结果，请检查发布状态。',
          DEPENDENCY_FAILED: '请检查 npm 依赖清单、锁文件和公开依赖来源。',
          BUILD_FAILED: '请检查安装脚本和 build 命令能否离线运行。',
          OUTPUT_INVALID: '请检查构建产物、文件类型和输出目录。',
          PUSH_FAILED: '镜像交付失败，请稍后重试。',
          BUILD_TIMEOUT: '构建超时，请检查构建脚本。'
        }
        throw new Notice(advice[result.error_code] || '本次发布失败，请检查状态后重试。')
      }
      if (!['queued', 'building', 'built', 'deploying', 'verifying', 'verified'].includes(result.status))
        throw new Notice('本次操作未生效，请查询发布记录。')
      if (publish && result.status !== 'verified')
        throw unconfirmed('尚未完成验收，请用 deploypop status 查询，不需要重复上传。')
    }
  })
}

async function locked(db, path, action) {
  mkdirSync(db, { recursive: true, mode: 0o700 })
  let lock
  const file = path + '.lock'
  try { lock = openSync(file, 'wx', 0o600) }
  catch (err) {
    if (err.code !== 'EEXIST') throw err
    // Serialize stale-owner checks so competing restarts cannot remove a new lock.
    const busy = unconfirmed('目录正在进行另一操作，请先用 deploypop status 查询。')
    let guard
    try {
      guard = openSync(file + '.recover', 'wx', 0o600)
      const pid = Number(readFileSync(file, 'utf8'))
      if (!Number.isSafeInteger(pid) || pid <= 0)
        throw new Notice('无法确认旧锁的归属。请先确认上次操作已退出，再移除此锁：' + file)
      try { process.kill(pid, 0); throw busy }
      catch (e) { if (e.code !== 'ESRCH') throw busy }
      unlinkSync(file)
      lock = openSync(file, 'wx', 0o600)
    } catch (e) {
      if (e.code === 'EEXIST' || e.code === 'ENOENT') throw busy
      throw e
    } finally {
      if (guard !== undefined) { closeSync(guard); unlinkSync(file + '.recover') }
    }
  }
  try {
    writeFileSync(lock, String(process.pid))
    return await action()
  } finally {
    closeSync(lock)
    unlinkSync(file)
  }
}

export async function projectCommand(args) {
  if (!process.stdin.isTTY && ['deploy', 'link', 'unlink', 'rollback'].includes(args[0])) {
    console.error('请在交互终端确认项目与目标。')
    process.exitCode = 1
    return
  }
  const io = terminal()
  try { await project(args, { vault: args[0] === 'unlink' ? null : await keyring(), ask: io.ask, print: console.log }) }
  catch (err) {
    console.error(err instanceof Notice || err instanceof PreviewError ? safe(err.message) : '操作失败，请检查目录、凭据库或网络。')
    process.exitCode = 1
  } finally { io.close() }
}
