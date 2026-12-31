import * as util from 'node:util'
import { PreviewError } from './plugins.js'
import { Notice } from './auth.js'

// The snapshot, JSON preview and browser receive metadata only.
const privateValues = new WeakMap()
const sources = ['.env.production.local', '.env.local', '.env.production', '.env']
const reserved = /^(?:PORT|HOME|PATH|PWD|HOSTNAME|SHELL|IFS|ENV|BASH_ENV|USER|TMPDIR|DATA_DIR|DATABASE_URL|DB|PG|MYSQL|POSTGRES|POSTGRESQL|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR)$|^(?:NODE_|NPM_|LD_|DYLD_|DEPLOYPOP_|DP_|BASH_|DB_|DATABASE_|PG[A-Z]|MYSQL_|POSTGRES|VITE_|NEXT_PUBLIC_|PUBLIC_|REACT_APP_|GODEBUG|GOTOOLCHAIN)/i
const exposed = /^(?:VITE_|NEXT_PUBLIC_|PUBLIC_|REACT_APP_)/i
const sensitive = /(?:PASS(?:WORD|WD)?|TOKEN|SECRET|API_?KEY|PRIVATE_?KEY|CREDENTIAL)/i
const valid = /^[A-Z_][A-Z0-9_]{0,79}$/

function label(name) {
  if (/^(?:SESSION|JWT|AUTH|COOKIE).*SECRET/.test(name)) return '登录会话密钥'
  if (/PASSWORD|PASSWD/.test(name)) return '登录或服务密码'
  if (/TOKEN|API_?KEY/.test(name)) return '接口访问凭证'
  if (/URL|ENDPOINT/.test(name)) return '服务地址'
  return '应用配置'
}

export function inspectSettings(entries, envFiles, runtime, report) {
  const backend = runtime === 'node' || runtime === 'go'
  const refs = new Set(), values = new Map()
  for (const [path, bytes] of Object.entries(entries)) {
    if (!/\.(?:[cm]?[jt]sx?|go|html|vue|svelte)$/i.test(path) || /(^|\/)(__tests__|test|tests|spec)\/|[.](test|spec)[.]/i.test(path)) continue
    const text = bytes.toString()
    const client = !backend || /^(?:'use client'|"use client")/m.test(text) || /^(?:public|client|frontend)\//.test(path)
    function add(name) {
      if (!valid.test(name)) return
      if ((client || exposed.test(name)) && sensitive.test(name))
        throw new PreviewError('网页可能把 ' + name + ' 发送到浏览器。请让 AI 把带密钥的请求移到服务端，再发布。')
      if (!client && !reserved.test(name)) refs.add(name)
    }
    for (const m of text.matchAll(/\b(?:process\.env\??\.|import\.meta\.env\.)([A-Z_][A-Z0-9_]*)(?![\w$])/g)) add(m[1])
    for (const m of text.matchAll(/\bprocess\.env(?:\?\.)?\[\s*(['"])([A-Z_][A-Z0-9_]*)\1\s*\]/g)) add(m[2])
    for (const m of text.matchAll(/\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Z_][A-Z0-9_]*)"\s*\)/g)) add(m[1])
    for (const m of text.matchAll(/\b(?:const|let|var)\s*\{([^{}]{1,512})\}\s*=\s*process\.env/g))
      for (const field of m[1].split(',')) add(field.trim().split(/[\s:=]/)[0])
  }
  if (!backend || !refs.size) return
  if (refs.size > 64) throw new PreviewError('配置项超过 64 项，请先精简本应用需要的配置。')
  const settings = []
  for (const file of sources) {
    if (!envFiles.has(file)) continue
    if (!util.parseEnv) throw new PreviewError('读取应用配置需要 Node.js 20.12 或更高版本。')
    let parsed
    try { parsed = util.parseEnv(envFiles.get(file)) }
    catch { throw new PreviewError('无法读取 ' + file + '，请检查格式。') }
    for (const name of refs) {
      if (!Object.hasOwn(parsed, name) || settings.some(s => s.name === name)) continue
      const v = parsed[name]
      if (v && !/[\0\r\n]|\$\{|\$\(/.test(v) && Buffer.byteLength(v) <= 4096) values.set(name, v)
      settings.push({ name, label: label(name), source: values.has(name) ? file : '' })
    }
  }
  for (const name of refs) if (!settings.some(s => s.name === name)) settings.push({ name, label: label(name), source: '' })
  report.settings = settings
  privateValues.set(report.settings, values)
  report.warnings.push('代码引用了 ' + settings.length + ' 项配置，请确认线上需要哪些。未找到的配置可在发布时填写。')
}

export function choices(snap, app) {
  const known = new Set(app?.runtime_names || [])
  const items = (snap.settings || []).map(item => ({ ...item, saved: known.delete(item.name) }))
  for (const name of known) {
    if (!valid.test(name) || reserved.test(name)) throw new Notice('线上配置名称无效，请核对服务版本。')
    items.push({ name, label: label(name), saved: true, source: '', unused: true })
  }
  return items
}

export function plan(items, answers, snap, check, app) {
  if (!items.length) return
  const invalid = new Notice('配置选择无效，请重新核对。')
  if (!Array.isArray(answers) || answers.length !== items.length) throw invalid
  if (JSON.stringify(snap.settings) !== JSON.stringify(check.settings)) throw new Notice('配置来源已变化，请重新确认。')
  const keep = [], set = Object.create(null)
  for (const [i, { name, saved, source }] of items.entries()) {
    const { mode, value } = answers[i] || {}
    if (mode === 'keep' && saved) keep.push(name)
    else if (mode === 'import' && source) {
      const local = privateValues.get(snap.settings)?.get(name)
      if (!local || local !== privateValues.get(check.settings)?.get(name)) throw new Notice('确认期间应用配置已变化，请重新确认。')
      set[name] = local
    } else if (mode === 'enter' && typeof value === 'string' && value && !/[\0\r\n]/.test(value) && Buffer.byteLength(value) <= 4096) set[name] = value
    else if (mode !== 'skip') throw invalid
  }
  if (!keep.length && !Object.keys(set).length && !app?.runtime_names?.length) return
  if (Buffer.byteLength(JSON.stringify(set)) > 32768) throw new Notice('配置内容超过 32 KiB，请精简后重试。')
  return { base: app?.verified_release_id || '', keep, set }
}

export async function promptSettings(items, ask) {
  const answers = []
  for (const item of items) {
    const { name, label, source, saved } = item
    const options = { s: 'skip', e: 'enter', ...(source ? { i: 'import' } : {}), ...(saved ? { k: 'keep' } : {}) }
    const input = await ask(label + ' ' + name + ' ' + (source ? 'i 从 ' + source + ' 导入 / ' : '') +
      (saved ? 'k 沿用 / s 移除' : 's 不需要') + ' / e 手动填写 / 回车取消：')
    if (!Object.hasOwn(options, input)) throw new Notice('已取消，未上传。')
    answers.push({ mode: options[input], value: input === 'e' ? await ask('输入配置值（隐藏）：', true) : undefined })
  }
  return answers
}
