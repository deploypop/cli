// Run on disposable hosts. No project directory, user credential or live API.
import { createServer } from 'node:http'
import { randomUUID, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const {selectNative,sendNative} = await import(pathToFileURL(resolve('candidate/src/native.js')))
const root = mkdtempSync(join(tmpdir(),'升级 check '))
const app = randomUUID(), id = randomUUID()
const zip = Buffer.from('synthetic transfer')
const release = {app_id:app,release_id:id,runtime:'static',status:'waiting_upload',
  source_sha256:createHash('sha256').update(zip).digest('hex')}
let puts=0
const server=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer fixture')
  const route='/v1/releases/'+id
  if(req.method==='PUT'){
    assert.equal(req.url,route+'/source')
    const chunks=[]
    for await (const b of req) chunks.push(b)
    assert.deepEqual(Buffer.concat(chunks),zip)
    puts++
    Object.assign(release,{status:'queued',source_received_at:new Date().toISOString()})
    return req.socket.destroy()
  }
  assert.equal(req.method,'GET')
  assert.equal(req.url,route)
  res.end(JSON.stringify(release))
})
try {
  const env={DEPLOYPOP_NATIVE_CHANNEL:'pilot'}
  const chosen=await selectNative({root,env})
  assert.equal(chosen?.version,'0.7.0','signed pilot unavailable')
  const site=join(root,'网页 demo')
  mkdirSync(site)
  writeFileSync(join(site,'index.html'),'<html><body>DeployPop</body></html>')
  const preview=execFileSync(chosen.bin,['preview',site],{encoding:'utf8',env:{SystemRoot:process.env.SystemRoot}})
  assert.match(preview,/index\.html/)
  const offline=()=>selectNative({root,env:{...env,DEPLOYPOP_NATIVE_AUTO_UPDATE:'0'}})
  assert.equal((await offline()).bin,chosen.bin)
  assert.equal(await selectNative({root,env:{DEPLOYPOP_NATIVE_AUTO_UPDATE:'0'}}),null)
  await new Promise((ok,fail)=>server.once('error',fail).listen(8080,'127.0.0.1',ok))
  const run=()=>sendNative(chosen,{origin:'http://127.0.0.1:8080',token:'fixture',release,zip})
  assert.equal((await run()).status,'queued')
  assert.equal((await run()).release_id,id)
  assert.equal(puts,1)
  writeFileSync(chosen.bin,'corrupt')
  assert.equal(await offline(),null)
  console.log(process.platform,process.arch,'verified signed download, Unicode preview, offline cache, one PUT after response loss, tamper rejection')
} finally {
  server.close()
  rmSync(root,{recursive:true,force:true,maxRetries:4})
}
