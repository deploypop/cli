// Trusted client-side detection only. The server independently selects its build recipe.
export class PreviewError extends Error {}
const script = (pkg, key) => typeof pkg.scripts?.[key] === 'string' && Boolean(pkg.scripts[key].trim())
const vite = pkg => Boolean(pkg.devDependencies?.vite || pkg.dependencies?.vite)
const plugins = [
  { id: 'static', kind: 'static', requires: ['index.html'],
    detect: pkg => !pkg.scripts?.build && !vite(pkg) },
  { id: 'vite', kind: 'static', requires: ['package.json', 'index.html'],
    detect: pkg => vite(pkg) && script(pkg, 'build') },
  { id: 'node', kind: 'web', requires: ['package.json'], storage: true,
    detect: pkg => script(pkg, 'start') },
  { id: 'go', kind: 'web', requires: ['go.mod'],
    validate(files, omitted, warnings) {
      if (files.some(f => f.endsWith('/go.mod'))) throw new PreviewError('请选择单个 Go 模块。')
      if (omitted.some(f => f.path === 'deploypop-go.txt')) throw new PreviewError('Go 入口文件被排除，请核对发布目录。')
      if (omitted.some(f => f.path === 'vendor')) warnings.add('vendor 不会上传，请提交 go.mod 和 go.sum。')
      if (files.includes('go.sum')) warnings.add('Go 依赖由构建器从指定代理自动下载并核对 go.sum。仅上传公开模块，未启用代理时需预置依赖。')
    },
    detect: (_pkg, files, entries) => {
      const target = entries['deploypop-go.txt']
      if (!target) return files.includes('main.go')
      const path = target.toString('utf8').replace(/\r?\n$/, '')
      if (target.length > 128 || !/^cmd\/[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(path) || !files.includes(path + '/main.go'))
        throw new PreviewError('deploypop-go.txt 应只包含已有入口的目录，例如 cmd/api。')
      return true
    } }
]
export const runtimes = plugins.map(p => p.id)
export const pluginFor = id => plugins.find(p => p.id === id)

export function classify(files, pkg, selected, entries) {
  if (!selected && pkg.workspaces) throw new PreviewError('Select one app inside this workspace. 请指定应用子目录。')
  // A start script in a Vite workspace may be a development server.
  if (!selected && vite(pkg) && script(pkg, 'start'))
    throw new PreviewError('Multiple runtime options. 请用 --runtime vite 或 --runtime node 选择。')
  const matches = plugins.filter(p =>
    (!selected || selected === p.id) && p.requires.every(f => files.includes(f)) &&
    (selected === 'static' || p.detect(pkg, files, entries)))
  if (selected && !matches.length) throw new PreviewError('所选类型缺少入口或运行脚本，请检查目录。')
  const apps = matches.filter(p => p.id !== 'static')
  if (apps.length > 1)
    throw new PreviewError('Multiple runtime options. 请选择 ' + apps.map(p => '--runtime ' + p.id).join(' 或 ') + '。')
  if (apps.length) return apps[0].id
  if (!selected && files.includes('go.mod'))
    throw new PreviewError('Go 项目缺少 main.go。多个命令请在 deploypop-go.txt 指定 cmd/名称。')
  if (!selected && files.some(name => /^(?:Dockerfile|(?:docker-)?compose\.ya?ml|requirements\.txt|pyproject\.toml|go\.mod|pom\.xml)$/i.test(name)))
    throw new PreviewError('Mixed runtime. 请选择子目录或指定 --runtime static。')
  if (matches.length) return matches[0].id
  throw new PreviewError('No supported entry point. 请指定包含 index.html、Vite 构建脚本、Node start 或 Go 入口的目录。')
}
