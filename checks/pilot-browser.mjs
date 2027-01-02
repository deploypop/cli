// Operator-only checks for public synthetic sites. Inputs contain no auth or project data.
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { isolated } from '../website/bridge/health/isolated.mjs'
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const {SITE:app_id,EXPECTED:expected}=process.env
if(!uuid.test(app_id)||!/^[0-9a-f]{64}$/.test(expected))throw Error('Invalid public target')
const url='https://'+app_id+'.apps.deploypop.com'
async function check(){
  const r=await fetch(url,{credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)})
  await r.body?.cancel()
  const release_id=r.headers.get('x-deploypop-release'),image_digest=r.headers.get('x-deploypop-image')
  if(!r.ok||!uuid.test(release_id)||!/^sha256:[0-9a-f]{64}$/.test(image_digest)||
    createHash('sha256').update(release_id+'\n'+image_digest).digest('hex')!==expected)throw Error('Version changed or unavailable')
  return {app_id,url,release_id,verified_release_id:release_id,image_digest}
}
const target=await check()
const root=mkdtempSync(join(tmpdir(),'check-')),path=join(root,'visitor.sock')
const server=createServer(socket=>{
  server.close()
  const child=spawn('sudo',['-n','unshare','--net','--','runuser','-u','visitor','--','env','-i',
    'HOME=/home/visitor','PATH=/usr/bin:/bin','/opt/visitor/node','/opt/visitor/worker.mjs'],
    {cwd:'/opt/visitor',stdio:['pipe','pipe','inherit'],timeout:40000})
  child.stdin.on('error',()=>socket.destroy())
  socket.on('error',()=>child.stdin.destroy())
  socket.pipe(child.stdin)
  child.stdout.pipe(socket)
  child.on('close',()=>socket.destroy())
})
try {
  server.listen(path)
  await once(server,'listening')
  const result=await isolated(target,{path})
  await check()
  console.log('Release and image matched before and after inspection',result.status,result.views,result.issues.map(i=>i.code))
  if(result.status!=='pass'||result.views.length!==2)process.exitCode=1
} finally {
  server.close()
  rmSync(root,{recursive:true,force:true})
}
