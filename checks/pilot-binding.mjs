// A local API fixture for the CLI packages installed by two generations of Skill.
import assert from 'node:assert/strict'
import { createHash,randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function binding(root,site,oldVersion){
  const base=join(root,'.deploypop','skill-cli')
  function load(version,file){
    const dirs=readdirSync(base).filter(d=>d.startsWith(version+'-'))
    assert.equal(dirs.length,1)
    return import(pathToFileURL(join(base,dirs[0],'node_modules','deploypop','src',file)))
  }
  const {project:legacy}=await load(oldVersion,'projects.js')
  const {project}=await load('0.7.0','projects.js')
  const {selectNative}=await load('0.7.0','native.js')
  const origin='http://127.0.0.1:8080',token=randomUUID()+'.'+'a'.repeat(64)
  const me={user_id:randomUUID(),workspace_id:randomUUID(),email:'pilot@example.invalid'}
  const app={app_id:randomUUID(),name:'pilot'}
  let release,created=0,registered=0,approved=0,js=0,go=0
  function receive(body){
    assert.equal(createHash('sha256').update(body).digest('hex'),release.source_sha256)
    release.status='verified'
    release.source_received_at=new Date().toISOString()
    app.verified_release_id=release.release_id
    return release
  }
  const io={
    vault:{getPassword:()=>JSON.stringify({origin,token})},dir:join(root,'bindings'),print(){},
    ask:async(q,hide,kind)=>{assert.equal(kind,'publish');approved++;return 'y'},
    selectNative:()=>selectNative({root,env:{DEPLOYPOP_NATIVE_CHANNEL:'pilot'}}),
    send:async(host,method,path,data,auth)=>{
      assert.equal(host,origin)
      assert.equal(auth,token)
      if(path==='me')return me
      if(path==='publish-capabilities')return {rules_version:1,plugins:{static:'v1'},transports:['zip']}
      if(path==='apps'){created++;return app}
      if(path==='apps/'+app.app_id)return app
      if(path==='apps/'+app.app_id+'/releases'){
        app.latest_release_id=randomUUID()
        release={...data,release_id:app.latest_release_id,app_id:app.app_id,status:'waiting_upload',ordinal:++registered}
        return release
      }
      if(path==='releases/'+release.release_id)return release
      if(method==='PUT'&&path==='releases/'+release.release_id+'/source'){js++;return receive(data)}
      assert.fail('unexpected request')
    }
  }
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token)
    const route='/v1/releases/'+release.release_id
    if(req.method==='PUT'){
      assert.equal(req.url,route+'/source')
      const parts=[]
      for await(const part of req)parts.push(part)
      go++
      receive(Buffer.concat(parts))
    }else assert.equal(req.url,route)
    res.end(JSON.stringify(release))
  })
  await new Promise((ok,fail)=>server.once('error',fail).listen(8080,'127.0.0.1',ok))
  try{
    const deploy=fn=>fn(['deploy',site,'--local'],io)
    await deploy(legacy)
    await deploy(project)
    assert.deepEqual([created,registered,approved,js,go],[1,1,1,1,0])
    writeFileSync(join(site,'index.html'),'<h1>Updated pilot</h1>')
    await deploy(project)
    assert.deepEqual([created,registered,approved,js,go],[1,2,2,1,1])
    console.log('Loopback fixture: one app, prior login, two approvals, one JS and one Go PUT')
  }finally{server.close()}
}
