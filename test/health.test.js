import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {issueText,repairText,scanSite} from '../src/health/diagnostics.mjs'
import {auditSite} from '../src/health/browser.mjs'
const files=entries=>Object.entries(entries).map(([path,value])=>({path,data:Buffer.from(value)}))

test('relative HTML, CSS, srcset and JS references are resolved without fetching or executing files',()=>{
 const findings=scanSite(files({
  'index.html':'<script src="app.js"></script><link rel="stylesheet" href="/css/main.css"><img srcset="small.png 1x, big.png 2x"><!--<img src="fake">-->',
  'small.png':'1','Big.png':'2',
  'css/main.css':'a{background:url(../hero.png?v=123#frag)}',
  'app.js':"fetch('http://localhost:3000/api?name=private'); import('./module.js')"
 }))
 assert.deepEqual(findings.map(i=>i.code),['casing','missing','local','missing'])
 assert.match(repairText(findings),/hero.png/)
 assert.match(repairText(findings,true),/module.js/)
 assert.doesNotMatch(JSON.stringify(findings)+repairText(findings),/private|frag|123|3000|fake/)
})
test('percent-encoded file names, nested pages, data URLs, build paths and file names with secrets',()=>{
 const map={'index.html':'<img src="assets/%E6%B5%B7.png?cache=a"><img src="data:image/png;base64,AAA">','assets/海.png':'png','pages/in.html':'<img src="../assets/海.png">'}
 assert.deepEqual(scanSite(files(map)),[])
 const input=files({'index.html':'<script type="module" src="/src/start.ts"></script><img src="/token-fake.png?pass=foo">'})
 assert.deepEqual(scanSite(input).map(x=>x.code),['source','missing'])
 assert.deepEqual(scanSite(input,'vite'),[])
 assert.doesNotMatch(scanSite(input).map(x=>issueText(x)).join(''),/token|fake|foo/)
})
test('inspection is bound to an application and verified release',async()=>{
 for(const fields of [{url:'https://unrelated.invalid'},{verified_release_id:randomUUID()},{image_digest:'bad'}]){
  const release_id=randomUUID(),app_id=randomUUID()
  const target={app_id,release_id,verified_release_id:release_id,url:'https://'+app_id+'.apps.deploypop.com',image_digest:'sha256:'+'a'.repeat(64)}
  const report=await auditSite({...target,...fields},{get:async()=>assert.fail('must not send any request')})
  assert.equal(report.status,'changed')
 }
})
