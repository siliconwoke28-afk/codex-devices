import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

const base=path.resolve(import.meta.dirname,'..');
const read=name=>readFile(path.join(base,name),'utf8');

test('standalone release has reproducible inputs and no private defaults',async()=>{
  for(const dir of ['','gui/']){
    const manifest=JSON.parse(await read(dir+'package.json'));
    const lock=JSON.parse(await read(dir+'package-lock.json'));
    assert.equal(manifest.license,'MIT');
    assert.equal(manifest.version,lock.packages[''].version);
    assert.equal(manifest.version,JSON.parse(await read('package.json')).version);
    for(const [name,item] of Object.entries(lock.packages)){
      if(!name)continue;
      assert.equal(new URL(item.resolved).origin,'https://registry.npmjs.org');
      assert(item.integrity);
    }
  }
  assert.match(await read('LICENSE'),/^MIT License/);
  // GitHub source archives contain no repository metadata.
  try{await access(path.join(base,'.git'));}catch(e){if(e.code==='ENOENT')return;throw e;}
  const files=execFileSync('git',['ls-files','-z'],{cwd:base,encoding:'utf8'}).split('\0').filter(Boolean);
  for(const name of files){
    assert(!/(?:^|\/)(?:desktop\.json|choices\.json|browser-link\.json|\.env(?:\..*)?|node_modules|id_rsa|id_ed25519|dist)(?:\/|$)|\.(?:zip|dmg|exe|pub|pem|pfx|key|log)$/i.test(name),name);
    await access(path.join(base,name));
  }
});
