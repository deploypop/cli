import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const run = (...args) => execFileSync(process.execPath, args, { cwd, encoding: 'utf8' })

test('CLI identifies the installed version and explains first deploy without login', () => {
  const entry = manifest.bin.deploypop
  for (const arg of ['-v', '--version']) assert.equal(run(entry, arg).trim(), manifest.version)
  assert.match(run(entry, '--help'), /npx deploypop deploy/)
})

test('npm package includes only the executable, runtime modules and public metadata', () => {
  const flags = ['pack', '--json', '--dry-run', '--ignore-scripts']
  const output = process.env.npm_execpath
    ? run(process.env.npm_execpath, ...flags)
    : execFileSync('npm', flags, { cwd, encoding: 'utf8' })
  const [tarball] = JSON.parse(output)
  assert.equal(tarball.id, 'deploypop@' + manifest.version)
  assert.deepEqual(tarball.files.map(file => file.path).sort(), [
    'README.md', 'bin/deploypop.js', 'package.json',
    'skills/deploypop/SKILL.md', 'skills/deploypop/agents/openai.yaml', 'skills/deploypop/scripts/run.mjs',
    'src/agent.js', 'src/auth.js', 'src/authorize.html', 'src/data.js',
    'src/health/browser.mjs', 'src/health/diagnostics.mjs',
    'src/migration.js', 'src/platform.js', 'src/plugins.js', 'src/preview.js', 'src/projects.js', 'src/share.js'
  ])
  assert.deepEqual(Object.keys(manifest.scripts), ['test'])
  assert.equal(manifest.publishConfig.registry, 'https://registry.npmjs.org/')
})
