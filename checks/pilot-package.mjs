// Test both real installs on the same machine without changing global packages.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { binding } from './pilot-binding.mjs'

const root=mkdtempSync(join(tmpdir(),'upgrade '))
try {
  for(const version of ['0.6.0','0.7.0']){
    const folder=join(root,'.deploypop','skill-cli',version+'-install')
    mkdirSync(folder,{recursive:true})
    const args=['install','--prefix','.','--ignore-scripts','--no-fund','--no-audit','--registry=https://registry.npmjs.org/',
      version==='0.6.0'?'deploypop@0.6.0':'https://codeload.github.com/deploypop/cli/tar.gz/refs/tags/v0.7.0']
    if(process.platform==='win32')execFileSync('cmd.exe',['/d','/c','npm.cmd',...args],{cwd:folder})
    else execFileSync('npm',args,{cwd:folder})
    const pkg=join(folder,'node_modules','deploypop')
    assert.equal(JSON.parse(readFileSync(join(pkg,'package.json'))).version,version)
    if(version==='0.7.0'){
      for(const name of ['projects.js','native.js','native.pub']){
        // Compare git blobs directly. Windows checkout may translate LF to CRLF.
        const expected=execFileSync('git',['-C','candidate','show','HEAD:src/'+name])
        assert.ok(expected.equals(readFileSync(join(pkg,'src',name))),name+' differs from tag')
      }
    }
  }
  const site=join(root,'中文 site')
  mkdirSync(site)
  writeFileSync(join(site,'index.html'),'<h1>First upload</h1>')
  await binding(root,site,'0.6.0')
} finally {rmSync(root,{recursive:true,force:true,maxRetries:4})}
