#!/usr/bin/env node
import { authCommand, help } from '../src/auth.js'
import { preview } from '../src/preview.js'

const args = process.argv.slice(2)
const usage = 'Usage: deploypop [preview [directory]] [--json]\nLocal preview only. No build or upload.'
if (args.includes('--help') || args.includes('-h')) {
  console.log(usage + '\n' + help)
} else if (['login', 'whoami', 'sessions', 'logout'].includes(args[0])) {
  await authCommand(args)
} else {
  const json = args.includes('--json')
  const params = args.filter(arg => arg !== '--json')
  try {
    if (params.length > 2 || (params.length && params[0] !== 'preview') || params[1]?.startsWith('-'))
      throw Error(usage)
    const result = preview(params[1] ?? '.')
    if (json) console.log(JSON.stringify(result, null, 2))
    else {
      console.log('DeployPop · local preview only\nProject:', JSON.stringify(result.root))
      console.log('Detected:', result.runtime)
      for (const file of result.files) console.log('  ' + JSON.stringify(file))
      console.log(result.files.length, 'files,', result.bytes, 'bytes,', result.skipped, 'entries skipped.')
      for (const warning of result.warnings) console.log('Review:', warning)
      console.log('No build or upload. Review files for secrets before sharing.')
    }
  } catch (err) {
    const message = err.code ? 'Cannot read project (' + err.code + ').' : err.message
    console.error(json ? JSON.stringify({ error: message }) : message)
    process.exitCode = 1
  }
}
