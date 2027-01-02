// This rehearsal changes only the channel URL in a disposable child process.
// The historical launcher, pinned key, signature checks and npm lock stay intact.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const root=mkdtempSync(join(tmpdir(),'previous user '))
const run=resolve(process.argv[2],'skills/deploypop/scripts/run.mjs')
try {
  const site=join(root,'网页')
  mkdirSync(site)
  writeFileSync(join(site,'index.html'),'<html lang="en"><body>Pilot</body></html>')
  const hook=join(root,'channel.mjs')
  writeFileSync(hook,`
    const original=globalThis.fetch
    const prefix='https://github.com/deploypop/skills/releases/'
    globalThis.fetch=(url,options)=>original(String(url)===prefix+'latest/download/deploypop-skill.json'
      ? prefix+'download/v0.8.2/deploypop-skill.json' : url,options)
  `)
  function invoke(mode,...args){
    const env={...process.env,HOME:root,USERPROFILE:root,npm_config_cache:join(root,'npm'),
      DEPLOYPOP_SKILL_AUTO_UPDATE:mode==='update'?'1':'0',npm_config_offline:String(mode==='offline')}
    const opts=mode==='update'?['--import',pathToFileURL(hook).href]:[]
    return execFileSync(process.execPath,[...opts,run,...args],{cwd:root,env,timeout:150000,encoding:'utf8'})
  }
  const old=JSON.parse(invoke('old','version'))
  assert.match(invoke('old','preview',site),/index\.html/)
  const selected=JSON.parse(invoke('update','version'))
  assert.deepEqual([selected.version,selected.cli,selected.check],['0.8.2','0.7.0','updated'])
  assert.equal(JSON.parse(invoke('offline','version')).version,'0.8.2')
  assert.match(invoke('offline','preview',site),/index\.html/)
  if(old.cli==='0.6.0')await (await import('./pilot-binding.mjs')).binding(root,site,old.cli)
  console.log(process.platform,process.arch,old.version,'to 0.8.2, CLI',old.cli,'to 0.7.0, offline preview passed')
} finally {rmSync(root,{recursive:true,force:true,maxRetries:5})}
