#!/usr/bin/env node
import { runtimes } from '../src/plugins.js'
import { createRequire } from 'node:module'
import { authCommand, help } from '../src/auth.js'
import { projectCommand, projectHelp } from '../src/projects.js'
import { dataSummary } from '../src/data.js'
import { preview } from '../src/preview.js'

const args = process.argv.slice(2)
const usage = 'Usage: deploypop [preview [directory]] [--json] [--runtime ' + runtimes.join('|') + ']\nLocal preview only. No build or upload.'
if (args.length === 1 && ['--version', '-v'].includes(args[0])) {
  console.log(createRequire(import.meta.url)('../package.json').version)
} else if (args.includes('--help') || args.includes('-h')) {
  console.log('DeployPop · npx deploypop deploy  (首次验证邮箱即免费注册，上传前会列出文件供确认)')
  console.log('npx deploypop status  ·  npx deploypop --version')
  console.log(usage + '\n' + help + '\n' + projectHelp)
  console.log('Operator rehearsal: deploypop platform prepare VERSION | deploy VERSION | check')
  console.log("Administrator: deploypop platform live stage VERSION DIR | capture/prepare/adopt/deploy/rollback VERSION | review/inspect VERSION FILE | submit/attest VERSION SIGNATURE | preflight/check/mail-check/recover")
} else if (args[0] === 'platform') {
  const { platform } = await import('../src/platform.js')
  try {
    console.log(JSON.stringify(platform(args.slice(1), process.env.DEPLOYPOP_OPERATOR_SSH_CONFIG)))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
} else if (args[0] === 'agent') {
  const { agentCommand } = await import('../src/agent.js')
  await agentCommand(args.slice(1))
} else if (['deploy', 'list', 'link', 'unlink', 'status', 'logs', 'history', 'rollback'].includes(args[0])) {
  await projectCommand(args)
} else if (['login', 'whoami', 'sessions', 'logout'].includes(args[0])) {
  await authCommand(args)
} else {
  const json = args.includes('--json')
  const params = args.filter(arg => arg !== '--json')
  try {
    const at = params.indexOf('--runtime')
    const runtime = at < 0 ? undefined : params.splice(at, 2)[1]
    if (at >= 0 && !runtimes.includes(runtime)) throw Error(usage)
    if (params.length > 2 || (params.length && params[0] !== 'preview') || params[1]?.startsWith('-'))
      throw Error(usage)
    const result = preview(params[1] ?? '.', runtime)
    if (json) console.log(JSON.stringify(result, null, 2))
    else {
      console.log('DeployPop · local preview only\nProject:', JSON.stringify(result.root))
      console.log('Detected:', result.runtime)
      for (const file of result.files) console.log('  ' + JSON.stringify(file))
      for (const skip of result.omitted) console.log('  - ' + JSON.stringify(skip.path), skip.reason)
      console.log(result.files.length, 'files,', result.bytes, 'bytes,', result.skipped, 'entries skipped.')
      for (const item of result.settings || []) console.log(item.label, item.name, item.source || '本机未找到可导入值')
      for (const warning of result.warnings) console.log('Review:', warning)
      for (const line of dataSummary(result.data)) console.log(line)
      console.log('No build or upload. Review files for secrets before sharing.')
    }
  } catch (err) {
    const message = err.code ? 'Cannot read project (' + err.code + ').' : err.message
    const { data } = err
    if (data && !json) for (const line of dataSummary(data)) console.error(line)
    console.error(json ? JSON.stringify({ error: message, data }) : message)
    process.exitCode = 1
  }
}
