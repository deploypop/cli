// Real Chrome, synthetic releases. No uploaded code or real sites in this suite.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {auditSite} from '../src/health/browser.mjs'
const app_id=randomUUID(),release_id=randomUUID(),url='https://'+app_id+'.apps.deploypop.com'
const target={app_id,release_id,verified_release_id:release_id,url,image_digest:'sha256:'+'a'.repeat(64)}
const cases=[
 ['healthy','<style>body{margin:2rem}</style><h1>Morning walk</h1>',[]],
 ['blank','<main id="root"></main>',['blank']],
 ['invisible','<p style="opacity:0">Invisible</p>',['blank']],
 ['broken','<h1>My page</h1><img src="/missing.png?key=neverPrint"><script>throw Error("neverPrint")</script>',['resource','script']],
 ['viewport','<main>Small</main>',['viewport']],
 ['mobile','<style>main{width:680px}</style><main>Wide</main>',['overflow']],
 ['console','<h1>Hi</h1><script>console.error("neverPrint")</script>',['console']],
 ['third-party','<h1>Hi</h1><img src="https://external.invalid/file"><script>fetch("/save",{method:"POST"}).catch(()=>{})</script>',['external','restricted']],
 ['mismatch','<h1>New</h1><script src="/other.js"></script>',['changed']]
]
for(const [name,html,expected] of cases){
 const urls=[]
 const get=async (uri,options)=>{
  urls.push(uri)
  assert.equal(options.method,'GET')
  assert.equal(options.credentials,'omit')
  assert.equal(options.redirect,'manual')
  const path=new URL(uri).pathname
  const headers={'Content-Type':'text/html','x-deploypop-release':release_id,'x-deploypop-image':target.image_digest}
  if(path==='/other.js')return new Response('void 0',{headers:{...headers,'content-type':'text/javascript','x-deploypop-release':randomUUID()}})
  const prefix=name==='viewport'?'':'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'
  return new Response(path==='/'?prefix+html:'',{status:path==='/'?200:404,headers})
 }
 const report=await auditSite(target,{get})
 const codes=[...new Set(report.issues.map(x=>x.code))]
 console.log(name,report.status,codes.join(','))
 assert.ok(urls.every(u=>u.startsWith(url+'/')&&!u.includes('/save')))
 assert.ok(!JSON.stringify(report).includes('neverPrint'))
 assert.deepEqual(codes.sort(),expected.sort(),JSON.stringify(report))
 if(name==='healthy')assert.equal(report.status,'pass')
 if(name==='third-party')assert.equal(report.status,'incomplete')
 if(name==='mobile')assert.deepEqual(report.views.map(v=>v.status),['pass','issues'])
 if(name==='mismatch')assert.equal(report.status,'changed')
}
