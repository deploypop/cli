import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { assetName, selectNative, inspect } from '../src/native.js'

const target = process.platform+'-'+process.arch
const file = assetName(target)
const day = 86400000
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'native check '))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  const {publicKey, privateKey} = generateKeyPairSync('ed25519')
  let manifest, bytes, now=Date.now()
  const calls=[]
  function publish(version, fields={}, executable=version) {
    bytes = Buffer.from('#!/bin/sh\necho "deploypop-native/1 '+executable+' '+target+'"\n')
    const hash = createHash('sha256').update(bytes).digest('hex')
    const payload = JSON.stringify({name:'deploypop-native',protocol:1,version,
      assets:{[file]:{sha256:hash,size:bytes.length}}, ...fields})
    manifest = JSON.stringify({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')})
  }
  publish('0.7.0')
  const fetcher=async(url,opts)=>{
    assert.equal(opts.redirect,'manual')
    assert.equal(opts.credentials,'omit')
    assert.ok(opts.signal)
    calls.push(url)
    return new Response(url.endsWith('.json')?manifest:bytes)
  }
  const choose=(overrides={})=>selectNative({root,now,publicKey,env:{},fetcher,...overrides})
  return {choose,calls,publish,publicKey,raw:()=>manifest,advance:()=>{now+=day+1},
    corrupt:()=>{bytes[0]^=1},forge:()=>{manifest=manifest.replace('0.7.0','0.8.0')}}
}

test('strictly bind signed metadata to the expected platform, protocol and product',t=>{
  const f=fixture(t)
  assert.equal(inspect(f.raw(),target,f.publicKey).version,'0.7.0')
  assert.throws(()=>inspect(f.raw(),target))
  assert.throws(()=>inspect(f.raw(),target==='linux-x64'?'darwin-x64':'linux-x64',f.publicKey))
  for(const changes of [{protocol:2},{name:'deploypop-skill'},{version:'../1.0.0'},{assets:{}},
    {assets:{[file]:{size:50<<20,sha256:'a'.repeat(64)}}}]){
    f.publish('0.7.1',changes)
    assert.throws(()=>inspect(f.raw(),target,f.publicKey))
  }
  assert.throws(()=>assetName('other-x64'))
})

test('invalid signature, unexpected redirect and changed archive fail closed',async t=>{
  const f=fixture(t)
  f.forge()
  assert.equal(await f.choose(),null)
  assert.equal(f.calls.length,1)
  f.advance()
  let n=0
  assert.equal(await f.choose({fetcher:async()=>{n++;return Response.redirect('https://unknown.invalid/archive')}}),null)
  assert.equal(n,1)
  f.advance()
  f.publish('0.7.1')
  f.corrupt()
  assert.equal(await f.choose(),null)
  assert.equal(f.calls.length,3)
})

test('cache selection, update, rollback protection and tamper recovery', {skip:process.platform==='win32'},async t=>{
  const f=fixture(t)
  const first=await f.choose()
  assert.equal(first.version,'0.7.0')
  assert.equal(f.calls.length,2)
  assert.equal((await f.choose()).bin,first.bin)
  assert.equal(f.calls.length,2)
  f.advance()
  f.publish('0.7.1')
  const next=await f.choose()
  assert.equal(next.version,'0.7.1')
  assert.equal(f.calls.length,4)
  assert.ok(existsSync(first.bin))
  f.advance()
  f.publish('0.6.0')
  assert.equal((await f.choose()).version,'0.7.1')
  assert.equal(f.calls.length,5)
  f.advance()
  f.publish('0.7.2',{},'0.7.1')
  assert.equal((await f.choose()).version,'0.7.1')
  f.advance()
  assert.equal((await f.choose({fetcher:async()=>{throw Error('offline')}})).version,'0.7.1')
  writeFileSync(next.bin,'changed')
  assert.equal((await f.choose()).bin,first.bin)
  writeFileSync(join(first.path,'manifest.json'),'{}')
  assert.equal(await f.choose(),null)
  f.advance()
  f.publish('0.7.1')
  assert.equal((await f.choose()).version,'0.7.1')
  assert.equal(readFileSync(next.bin,'utf8').startsWith('#!'),true)
})

test('opt-out, offline and concurrent first use', {skip:process.platform==='win32'},async t=>{
  const f=fixture(t)
  for(const env of [{DEPLOYPOP_NATIVE:'0'},{npm_config_offline:'true'},{DEPLOYPOP_SKILL_AUTO_UPDATE:'0'},{DEPLOYPOP_NATIVE_AUTO_UPDATE:'0'}])
    assert.equal(await f.choose({env}),null)
  assert.equal(f.calls.length,0)
  const results=await Promise.all([f.choose(),f.choose()])
  assert.equal(f.calls.length,2)
  assert.equal(results.filter(Boolean).length,1)
  f.advance()
  assert.equal((await f.choose({env:{npm_config_offline:'true'}})).version,'0.7.0')
  assert.equal(f.calls.length,2)
})

test('pilot uses a fixed tag and never populates the stable cache', {skip:process.platform==='win32'}, async t=>{
  const f=fixture(t)
  const pilot={env:{DEPLOYPOP_NATIVE_CHANNEL:'pilot'}}
  assert.equal((await f.choose(pilot)).version,'0.7.0')
  assert.equal(f.calls[0],'https://github.com/deploypop/cli/releases/download/v0.7.0/deploypop-native.json')
  assert.equal(await f.choose({env:{DEPLOYPOP_NATIVE_AUTO_UPDATE:'0'}}),null)
  f.advance()
  f.publish('0.7.1')
  assert.equal((await f.choose(pilot)).version,'0.7.0')
  assert.equal((await f.choose()).version,'0.7.1')
})
