// Build offline first. Sign the exact reviewed binaries separately, outside CI.
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign } from 'node:crypto'
import { readFileSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assetName, inspect } from '../src/native.js'

const root = fileURLToPath(new URL('../',import.meta.url))
const {version} = JSON.parse(readFileSync(join(root,'package.json')))
const [command,dest,signer] = process.argv.slice(2)
if (!dest || !['build','sign'].includes(command) || !/^\d+\.\d+\.\d+$/.test(version))
  throw Error('native-release.mjs build OUT | sign OUT KEY')
const out = resolve(dest)
if (out.startsWith(root)) throw Error('Use a new directory outside the repo')
if (command==='build') mkdirSync(out,{mode:0o700})
const assets = {}
const targets = ['darwin-arm64','darwin-x64','linux-arm64','linux-x64','win32-arm64','win32-x64']
if (!readFileSync(join(root,'src/native.pub')).equals(readFileSync(join(root,'native/native.pub'))))
  throw Error('Inconsistent release keys')
for (const target of targets) {
  const [os,cpu] = target.split('-')
  const name = assetName(target), bin = join(out,name)
  if (command==='build') {
    execFileSync('go',['build','-trimpath','-buildvcs=false','-ldflags','-s -w -X main.version='+version,'-o',bin,'.'],
      {cwd:join(root,'native'),stdio:'inherit',env:{...process.env,CGO_ENABLED:'0',GOOS:os==='win32'?'windows':os,GOARCH:cpu==='x64'?'amd64':cpu}})
  }
  if (!lstatSync(bin).isFile()) throw Error('Expected a regular binary')
  const b = readFileSync(bin)
  assets[name]={size:b.length,sha256:createHash('sha256').update(b).digest('hex')}
}
const payload = JSON.stringify({name:'deploypop-native',version,protocol:1,assets})
if (command==='sign') {
  const st = lstatSync(signer)
  if (!st.isFile() || resolve(signer).startsWith(root) || (process.platform!=='win32' && st.mode & 0o077))
    throw Error('Use a private, owner-only key outside the checkout')
  const key = createPrivateKey(readFileSync(signer))
  if (key.asymmetricKeyType!=='ed25519') throw Error('Unexpected key type')
  const raw = JSON.stringify({payload,signature:sign(null,Buffer.from(payload),key).toString('base64')})
  for (const target of targets) inspect(raw,target)
  writeFileSync(join(out,'deploypop-native.json'),raw,{flag:'wx'})
}
console.log(payload)
