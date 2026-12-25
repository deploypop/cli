// Anonymous, read-only, version-bound rendering. The browser itself never needs DNS.
// The only network client here is the bounded same-origin GET below.
import { safeAsset } from './diagnostics.mjs'
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const partial=new Set(['limited','timeout','external','restricted','unavailable'])
const views=[{width:1440,height:900},{width:390,height:844}]
const result=issues=>issues.some(i=>i.code==='changed')?'changed':
  issues.some(i=>!partial.has(i.code))?'issues':issues.length?'incomplete':'pass'
export const incomplete=()=>({status:'incomplete',issues:[{code:'unavailable'}],views:[]})
function matches(target,r){
  return r.headers.get('x-deploypop-release')===target.release_id&&
    r.headers.get('x-deploypop-image')===target.image_digest
}
async function body(r,budget){
  if(!r.body)return Buffer.alloc(0)
  const parts=[]
  for await(const part of r.body){
    budget.bytes-=part.length
    if(budget.bytes<0)throw Error('limited')
    parts.push(part)
  }
  return Buffer.concat(parts)
}
async function render(browser,target,viewport,get,signal){
  const {width}=viewport,issues=[],seen=new Set()
  const budget={bytes:32*1024*1024}
  let requests=0,documentSeen=false,done=false,pending=0
  function add(code,asset=''){
    if(done)return
    asset=safeAsset(asset)
    if(seen.has(code+':'+asset))return
    if(issues.length>=8&&code!=='changed'&&code!=='blank')return
    seen.add(code+':'+asset)
    issues.push({width,code,asset})
  }
  const ctx=await browser.newContext({viewport,isMobile:width<600,hasTouch:width<600,acceptDownloads:false,
    serviceWorkers:'block',reducedMotion:'reduce',permissions:[]})
  try{
    await ctx.routeWebSocket('**/*',socket=>{add('restricted');void socket.close().catch(()=>{})})
    await ctx.route('**/*',async route=>{
      const request=route.request()
      pending++
      let response
      const stop=async(code,asset)=>{
        add(code,asset)
        await response?.body?.cancel().catch(()=>{})
        return route.abort().catch(()=>{})
      }
      try{
        const url=new URL(request.url())
        if(signal.aborted||done)return stop('timeout')
        if(++requests>120||budget.bytes<0)return stop('limited')
        if(url.origin!==target.url||url.username||url.password)return stop('external')
        const kind=request.resourceType()
        if(request.method()!=='GET'||(kind==='document'&&(documentSeen||url.href!==target.url+'/')))return stop('restricted')
        if(kind==='document')documentSeen=true
        const asset=url.pathname
        response=await get(url.href,{method:'GET',credentials:'omit',redirect:'manual',cache:'no-store',
          signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])})
        if(response.status>=300&&response.status<400)return stop('restricted')
        if(!response.ok)return stop('resource',asset)
        if(!matches(target,response))return stop('changed')
        const headers={}
        for(const key of ['content-type','content-security-policy','x-content-type-options','referrer-policy']){
          const value=response.headers.get(key)
          if(value)headers[key]=value
        }
        if(['stylesheet','script','image','font'].includes(kind)&&/^text\/html/i.test(headers['content-type']||''))add('resource',asset)
        if(Number(response.headers.get('content-length'))>budget.bytes)return stop('limited')
        const data=await body(response,budget)
        await route.fulfill({status:response.status,headers,body:data})
      }catch(e){
        if(!done)await stop(e.message==='limited'?'limited':e.name==='TimeoutError'?'timeout':'resource')
      }finally{pending--}
    })
    const page=await ctx.newPage()
    page.setDefaultTimeout(3500)
    page.on('pageerror',e=>{
      const frame=String(e.stack||'').split('\n').slice(1,4).find(line=>line.includes(target.url+'/'))
      const path=frame?.split(target.url+'/')[1]?.split(/[?#:)]/)[0]
      add('script',path||'')
    })
    page.on('crash',()=>add('unavailable'))
    page.on('dialog',d=>{add('restricted');void d.dismiss().catch(()=>{})})
    ctx.on('page',p=>{add('restricted');void p.close().catch(()=>{})})
    let consoleError=false
    page.on('console',msg=>{if(msg.type()==='error')consoleError=true})
    const response=await page.goto(target.url+'/',{waitUntil:'domcontentloaded',timeout:8500})
    if(!response?.ok()||!documentSeen)throw Error('navigation')
    await page.waitForLoadState('load',{timeout:3000}).catch(()=>add('timeout'))
    await page.waitForTimeout(700)
    for(let i=0;i<8&&pending;i++)await page.waitForTimeout(150)
    if(pending)add('timeout')
    const info=await page.evaluate(()=>{
      const doc=document.documentElement
      const visible=el=>{
        const rect=el.getBoundingClientRect(),style=getComputedStyle(el)
        return rect.width>0&&rect.height>0&&rect.top<innerHeight&&rect.bottom>0&&
          rect.left<innerWidth&&rect.right>0&&style.visibility!=='hidden'&&Number(style.opacity)>0
      }
      const broken=Array.from(document.images).some(img=>img.complete&&!img.naturalWidth&&img.hasAttribute('src')&&img.loading!=='lazy')
      const content=Array.from(document.querySelectorAll('body,body *')).slice(0,8000).some(el=>visible(el)&&
        (el.matches('svg,img,video,canvas,input,button,textarea,select')||getComputedStyle(el).backgroundImage!=='none'||
        Array.from(el.childNodes).some(n=>n.nodeType===3&&n.textContent.trim())))
      const layoutWidth=document.compatMode==='BackCompat'?document.body.clientWidth:doc.clientWidth
      return {overflow:Math.max(doc.scrollWidth,document.body.scrollWidth)>layoutWidth+2,layoutWidth,broken,content}
    })
    if(info.overflow)add('overflow')
    else if(width<600&&info.layoutWidth>width+4)add('viewport')
    if(info.broken&&!issues.some(i=>['resource','external','restricted'].includes(i.code)))add('image')
    if(consoleError&&!issues.some(i=>['resource','script','external','restricted','limited','changed'].includes(i.code)))add('console')
    // Inspect the painted pixels in a separate clean realm, never in the application.
    const png=await page.screenshot({timeout:2800,fullPage:false})
    const clean=await browser.newPage()
    try{
      const painted=await clean.evaluate(async data=>{
        const img=new Image()
        img.src='data:image/png;base64,'+data
        await img.decode()
        const canvas=document.createElement('canvas')
        canvas.width=160;canvas.height=120
        const ctx=canvas.getContext('2d')
        ctx.drawImage(img,0,0,160,120)
        const p=ctx.getImageData(0,0,160,120).data
        let count=0
        for(let i=4;i<p.length;i+=4){
          if(Math.abs(p[i]-p[0])+Math.abs(p[i+1]-p[1])+Math.abs(p[i+2]-p[2])>12&&++count>=4)return true
        }
        return false
      },png.toString('base64'))
      if(!painted||!info.content)add('blank')
    }finally{await clean.close().catch(()=>{})}
  }catch(e){
    if(!issues.length)add(e.name==='TimeoutError'?'timeout':'unavailable')
  }finally{
    done=true
    await ctx.close().catch(()=>{})
  }
  const status=result(issues)
  return {width,status,requests,issues:status==='changed'?[{width,code:'changed'}]:issues}
}

export async function auditSite(target,{get=fetch,channel='chrome',timeout=26000}={}){
  if(!id.test(target.app_id)||!id.test(target.release_id)||target.verified_release_id!==target.release_id||
    target.url!=='https://'+target.app_id+'.apps.deploypop.com'||!/^sha256:[a-f0-9]{64}$/.test(target.image_digest))
    return {status:'changed',issues:[{code:'changed'}],views:[]}
  const controller=new AbortController()
  let browser,alarm
  async function run(){
    const {chromium}=await import('playwright-core')
    if(controller.signal.aborted)return incomplete()
    const env={}
    for(const key of ['PATH','HOME','TMPDIR','TEMP','TMP','LANG','SYSTEMROOT','SystemRoot','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)','USERPROFILE'])
      if(process.env[key])env[key]=process.env[key]
    browser=await chromium.launch({channel,env,chromiumSandbox:true,timeout:8000,args:[
      '--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking','--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-extensions'
    ]})
    if(controller.signal.aborted){await browser.close();return incomplete()}
    const reports=[]
    for(const viewport of views){
      const view=await render(browser,target,viewport,get,controller.signal)
      reports.push(view)
      if(view.status==='changed'||controller.signal.aborted)break
    }
    const issues=reports.flatMap(v=>v.issues)
    return {status:result(issues),issues,views:reports.map(({issues,...view})=>view)}
  }
  try{
    return await Promise.race([run(),new Promise(resolve=>{
      alarm=setTimeout(()=>resolve({status:'incomplete',issues:[{code:'timeout'}],views:[]}),timeout)
    })])
  }catch{return incomplete()}
  finally{
    clearTimeout(alarm)
    controller.abort()
    if(browser)await Promise.race([browser.close().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,1500).unref())])
  }
}
