// Optional desktop smoke test. Provide Playwright via NODE_PATH and a local Chrome.
// Keep credentials, responses, archives and project bindings inside this fixture.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { runAgent } from '../src/agent.js'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
const base = mkdtempSync(join(tmpdir(), 'pop-ui-'))
try {
  for (const [runtime, width] of [['static', 1280], ['vite', 390], ['node', 320], ['node', 390], ['node', 520], ['node', 521], ['node', 1280], ['node', 1600]]) {
    const page = await browser.newPage({ viewport: { width, height: width === 1280 ? 720 : 850 }, colorScheme: [390,521,1600].includes(width) ? 'dark' : 'light' })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
      ? route.continue() : route.abort())
    const root = join(base, 'demo-' + runtime + width)
    mkdirSync(root)
    writeFileSync(join(root, '.env'), 'DUMMY=1')
    if (runtime !== 'node') writeFileSync(join(root, 'index.html'), '<h1>Demo</h1>')
    if (runtime === 'vite') writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: {build:'vite build'}, devDependencies: { vite:'*' } }))
    if (runtime === 'node') {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: {start:'node app.js'} }))
      writeFileSync(join(root, 'app.js'), "console.log(!!(process.env.YES_TOKEN && process.env.SESSION_SECRET))")
      writeFileSync(join(root, '.env.local'), 'YES_TOKEN=fixture-value')
    }
    const app_id = randomUUID(), release_id = randomUUID()
    const me = { user_id: randomUUID(), workspace_id: randomUUID(), email: 'creator@example.invalid' }
    let saved, opened, upload = 0, binding
    const io = {
      dir: join(base, 'bindings'), timeout: 8000,
      open: async url => { await page.goto(url); opened() },
      vault: { getPassword: () => saved, setPassword: value => { saved = value } },
      send: async (_, method, path, data) => {
        if (path === 'auth/challenges') return { challenge_id: randomUUID() }
        if (path === 'auth/sessions') {
          assert.equal(data.code, '12345678')
          return { ...me, token: randomUUID() + '.' + 'a'.repeat(64) }
        }
        if (path === 'runtime-config') return {runtime_import:true}
        if (path === 'me') return me
        if (path === 'apps') return { app_id }
        if (path === 'apps/' + app_id) return { app_id, runtime_names: runtime === 'node' ? ['YES_TOKEN','SESSION_SECRET'] : [], verified_release_id: release_id, name: 'demo-' + runtime }
        if (path === 'apps/' + app_id + '/releases') {
          assert.equal(data.runtime, runtime)
          if (runtime === 'node') {
            assert.equal(data.runtime_config.set.YES_TOKEN,'fixture-value')
            assert.equal(data.runtime_config.set.SESSION_SECRET,'test-only')
          }
          binding = { app_id, runtime_configured: runtime === 'node', release_id, ordinal: 1, source_sha256: data.source_sha256, publisher_enabled: true }
          return { ...binding, status: 'waiting_upload' }
        }
        if (path === 'releases/' + release_id + '/source') {
          assert.equal(createHash('sha256').update(data).digest('hex'), binding.source_sha256)
          upload++
          if (runtime === 'static') await page.getByText(/正在上传或核对收件回执/).waitFor()
          return { ...binding, status: 'verified', verified_release_id: release_id, image_digest: 'image',
            url: 'https://' + app_id + '.apps.deploypop.com' }
        }
        assert.fail(method + ' ' + path)
      },
      auditSite: async () => ({status:'pass',views:[{width:1440,status:'pass'},{width:390,status:'pass'}],issues:[]}),
      getPublic: async () => new Response('', { headers: { 'x-deploypop-release': release_id, 'x-deploypop-image': 'image' } })
    }
    for (const first of [true, false]) {
      const ready = new Promise(resolve => { opened = resolve })
      const operation = runAgent([root], io)
      await Promise.race([ready, operation.then(r => { throw Error(JSON.stringify(r)) })])
      assert.equal(new URL(page.url()).hash, '')
      if (first) {
        await page.fill('input', me.email)
        await page.click('#next')
        await page.fill('input[type=password]', '12345678')
        await page.click('#next')
      }
      await page.waitForSelector('#summary:visible')
      assert.ok((await page.innerText('#summary')).includes(runtime))
      assert.ok((await page.innerText('h1')).includes(first ? '确认公开' : '更新'))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      assert.equal(upload, first ? 0 : 1)
      if (runtime === 'node') {
        assert.ok(!(await page.content()).includes('fixture-value'))
        if (first) {
          await page.focus('[aria-label="YES_TOKEN"]')
          await page.selectOption('[aria-label="YES_TOKEN"]','import')
          await page.selectOption('[aria-label="SESSION_SECRET"]','enter')
          await page.fill('input[aria-label="填写 SESSION_SECRET"]','test-only')
        } else assert.equal(await page.inputValue('[aria-label="YES_TOKEN"]'),'keep')
      }
      if (process.env.SHOT_DIR && first) await page.screenshot({ fullPage:true, path: join(process.env.SHOT_DIR, runtime + width + '.png') })
      await page.click(first ? '#next' : '#cancel')
      const result = await operation
      assert.equal(result.status, first ? 'verified' : 'cancelled')
      if (first) assert.equal(await page.innerText('a:visible'), result.url)
      assert.equal(upload, 1)
      assert.deepEqual(errors, [])
    }
    console.log(runtime, width, 'new sign-in, review, simulated publish, cancel update OK')
    await page.close()
  }
} finally {
  await browser.close()
  rmSync(base, { recursive: true, force: true })
}
