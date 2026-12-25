// A skills installer copies only this skill directory. Resolve the matching
// CLI outside the user's website, even if it has its own npm configuration.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, delimiter, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'

const version = '0.2.0'
const cache = join(homedir(), '.deploypop', 'skill-cli')
const target = join(cache, version + '-' + process.platform + '-' + process.arch)

function entry(dir) {
  const root = join(dir, 'node_modules', 'deploypop')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const file = join(root, 'bin', 'deploypop.js')
  if (pkg.name !== 'deploypop' || pkg.version !== version || !existsSync(file)) throw Error()
  return file
}

function install() {
  if (existsSync(target)) return entry(target)
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  const tmp = mkdtempSync(join(cache, 'install-'))
  try {
    const args = ['install', '--prefix', '.', '--global=false', '--no-save', '--no-package-lock', '--ignore-scripts',
      '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', 'deploypop@' + version]
    const windows = process.platform === 'win32'
    // No project path, command arguments or file contents are passed to npm.
    const paths = (process.env.PATH || '').split(delimiter).filter(p =>
      isAbsolute(p) && p !== process.cwd() && !/[\\/]node_modules[\\/]\.bin[\\/]?$/.test(p))
    const env = { ...process.env, PATH: [dirname(process.execPath), ...paths].join(delimiter) }
    for (const key of Object.keys(env)) {
      if (/^npm_config_/i.test(key) && !/^npm_config_(cache|offline|prefer_offline|fetch_retries)$/i.test(key)) delete env[key]
    }
    const child = spawnSync(windows ? 'cmd.exe' : 'npm', windows ? ['/d', '/c', 'npm.cmd', ...args] : args,
      { cwd: tmp, env, timeout: 120000, stdio: 'ignore', windowsHide: true })
    if (child.status !== 0) throw Error()
    entry(tmp)
    // Parallel first runs may finish together. Only use a complete installation.
    try { renameSync(tmp, target) }
    catch (err) { if (!existsSync(target)) throw err }
    return entry(target)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

const [command, ...args] = process.argv.slice(2)
function fail(message) {
  console.error(JSON.stringify({ status: 'setup_failed', message }))
  process.exitCode = 1
}
if (Number(process.versions.node.split('.')[0]) < 20) {
  fail('DeployPop requires Node.js 20+ and npm. 请安装 Node.js 20 或更高版本及 npm。')
} else if (!['preview', 'agent', 'status'].includes(command)) {
  fail('Expected preview, agent or status.')
} else {
  let cli
  try { cli = install() }
  catch {
    fail('Cannot load deploypop@' + version + '. Check npm, network and ~/.deploypop/skill-cli permissions. 请检查 npm、网络和缓存目录权限。')
  }
  if (cli) {
    process.argv = [process.execPath, cli, command, ...args]
    await import(pathToFileURL(cli).href)
  }
}
