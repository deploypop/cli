import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'deploypop skill '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const skill = join(home, 'copy')
  cpSync(new URL('../skills/deploypop/', import.meta.url), skill, { recursive: true })
  const project = join(home, 'new project')
  mkdirSync(project)
  writeFileSync(join(project, 'index.html'), '<title>Check</title>')
  writeFileSync(join(project, '.env'), 'DUMMY=1')
  writeFileSync(join(project, '.npmrc'), 'registry=https://example.invalid')
  mkdirSync(join(project, 'node_modules', '.bin'), { recursive: true })
  writeFileSync(join(project, 'node_modules', '.bin', 'deploypop'), 'exit 1')
  const dir = join(home, '.deploypop', 'skill-cli', manifest.version + '-' + process.platform + '-' + process.arch)
  const pkg = join(dir, 'node_modules', 'deploypop')
  const cmd = (...args) => spawnSync(process.execPath, [join(skill, 'scripts/run.mjs'), ...args], {
    encoding: 'utf8', cwd: project,
    env: { ...process.env, HOME: home, USERPROFILE: home, npm_config_cache: join(home, 'empty'), npm_config_offline: 'true' }
  })
  return { pkg, project, cmd, dir }
}

test('a copied skill reuses its matching CLI outside the website and preserves the project', t => {
  const { cmd, project, pkg } = setup(t)
  mkdirSync(join(pkg, 'bin'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify(manifest))
  writeFileSync(join(pkg, 'bin/deploypop.js'), 'console.log(JSON.stringify([process.cwd(), ...process.argv.slice(2)]))')
  const before = readdirSync(project)
  const res = cmd('preview', project, '--json')
  assert.equal(res.status, 0, res.stderr)
  assert.deepEqual(JSON.parse(res.stdout).slice(1), ['preview', project, '--json'])
  assert.deepEqual(readdirSync(project), before)
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'deploypop', version: '0.0.1' }))
  assert.equal(JSON.parse(cmd('agent', project).stderr).status, 'setup_failed')
})

test('no network and no cached package: safe failure, no partial installation or fallback', t => {
  const { cmd, dir, project } = setup(t)
  const before = readdirSync(project)
  const result = cmd('preview', project, '--json')
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(JSON.parse(result.stderr).message, new RegExp('deploypop@' + manifest.version))
  assert.deepEqual(readdirSync(join(dir, '..')), [])
  assert.deepEqual(readdirSync(project), before)
  assert.equal(JSON.parse(cmd('deploy', project).stderr).status, 'setup_failed')
})
