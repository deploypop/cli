import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectSettings, choices, plan } from '../src/settings.js'

test('Go config, production precedence, exact values, reuse and deletion', () => {
  const report = { warnings: [] }
  inspectSettings({'main.go':'os.Getenv("YES_TOKEN"); os.LookupEnv("PORT"); os.Getenv("NODE_OPTIONS")'},
    new Map([['.env','YES_TOKEN=default'],['.env.production.local','YES_TOKEN="你好 # = demo"']]),'go', report)
  assert.doesNotMatch(JSON.stringify(report),/你好|default|NODE_OPTIONS|PORT/)
  const app = { verified_release_id:'current',runtime_names:['YES_TOKEN','OLD'] }
  const rows = choices(report,app)
  assert.equal(rows.length,2)
  const saved = plan(rows,[{mode:'keep'},{mode:'skip'}],report,report,app)
  assert.deepEqual(saved.keep,['YES_TOKEN'])
  assert.equal(saved.base,'current')
  const changed = plan(rows,[{mode:'import'},{mode:'skip'}],report,report,app)
  assert.equal(changed.set.YES_TOKEN,'你好 # = demo')
  assert.throws(()=>plan(rows,[{mode:'import'},{mode:'import'}],report,report,app))
})
test('public secret references are blocked', () => {
  for (const runtime of ['node','vite']) assert.throws(() => inspectSettings({'app.js':'import.meta.env.VITE_API_KEY'},new Map(),runtime,{}), /浏览器/)
})

test('only literal settings are imported, never prefixes of computed names', () => {
  const report = { warnings: [] }
  inspectSettings({'app.js':`process.env['UN'+'USED']; process.env?.[ "LOGIN_PASSWORD" ]; process.env.HALF$NAME; process.env['FULL']`,
    'main.go':'os.Getenv("PREFIX"+suffix); os.LookupEnv("READY")'}, new Map(), 'node', report)
  assert.deepEqual(report.settings.map(s => s.name), ['LOGIN_PASSWORD','FULL','READY'])
})
