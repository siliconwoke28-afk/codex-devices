import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {grantLocal,files} from '../desktop/files.mjs';
import {appAction,describe,nativeApp} from '../desktop/apps.mjs';
import {validateDesktop,validateGrants} from '../desktop/schema.mjs';
import {share} from '../desktop/session.mjs';
import {startRelay} from '../relay.mjs';
import {invoke} from '../mcp.mjs';

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'devices-'));
  const root=path.join(temp,'目录');
  fs.mkdirSync(root);
  const local=grantLocal(root,'folder',true);
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const action=(op,name,opts)=>({kind:'files',op,grant:local.grant.id,path:name,...opts});
  return {root,temp,local,run:(...args)=>files(local,action(...args)),action};
}

test('local folder create/read/revision/copy/move/trash/restore; refuse stale writes',t=>{
  const {run,root}=fixture(t);
  run('mkdir','文档');
  run('write','文档/a',{text:'abc'});
  const {revision,text}=run('read','文档/a');
  assert.equal(text,'abc');
  assert.throws(()=>run('write','文档/a',{text:'oops'}));
  run('write','文档/a',{text:'新',revision});
  assert.throws(()=>run('write','文档/a',{text:'stale',revision}));
  run('copy','文档/a',{to:'b'});
  assert.throws(()=>run('move','b',{to:'文档/a'}));
  run('move','b',{to:'c'});
  const trash=run('trash','c');
  assert(!fs.existsSync(path.join(root,'c')));
  run('restore',trash.path,{to:'c'});
  assert.equal(run('read','c').text,'新');
  assert.equal(run('list','.').entries.length,2);
  assert.throws(()=>run('trash','.'));
});
test('binary and UTF8 offsets do not drop data at character boundaries',t=>{
  const {run,root}=fixture(t);
  const long='中'.repeat(13000);
  fs.writeFileSync(path.join(root,'long'),long);
  const first=run('read','long');
  assert(!first.revision);
  assert.equal(first.text+run('read','long',{offset:first.next}).text,long);
  run('write','x',{text:'/wA=',encoding:'base64'});
  assert.throws(()=>run('read','x'),/base64/);
  assert.equal(run('read','x',{encoding:'base64'}).text,'/wA=');
});
test('read-only and path boundaries including junctions, links and swapped roots',t=>{
  const {root,temp,local,action,run}=fixture(t);
  const ro=grantLocal(root,'folder');
  const outside=path.join(temp,'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside,'data'),'secret');
  fs.linkSync(path.join(outside,'data'),path.join(root,'hard'));
  fs.symlinkSync(outside,path.join(root,'link'),'junction');
  for(const name of ['hard','link/data','../outside/data','a/../b','C:\\bad','/etc','file:stream','a\\b','CON.txt','a.','a ','','a//b']) {
    assert.throws(()=>run('read',name));
    assert.throws(()=>run('write',name,{text:'bad'}));
  }
  assert.throws(()=>files(ro,{...action('mkdir','bad'),grant:ro.grant.id}));
  assert.throws(()=>files(ro,action('list','.')));
  assert.throws(()=>run('copy','hard',{to:'b'}));
  assert.throws(()=>run('mkdir','link/inside'));
  assert.throws(()=>validateGrants([{...local.grant,root}]));
  assert.throws(()=>validateDesktop({...action('list','.'),exec:'cmd'},[local.grant]));
  fs.renameSync(root,path.join(temp,'old'));
  fs.mkdirSync(root);
  assert.throws(()=>run('list','.'));
  assert.equal(fs.readFileSync(path.join(outside,'data'),'utf8'),'secret');
});
test('control refs are temporary, scoped, single-use and never run a supplied program or script',async t=>{
  const {local}=fixture(t);
  local.grant={kind:'app',id:randomUUID(),label:'Test'};
  const act=(op,props)=>({grant:local.grant.id,kind:'app',op,...props});
  const calls=[];
  const run=async a=>{
    calls.push(a);
    if(a.op==='inspect') return {target:'123',items:[{key:'key',label:'Find',role:'Edit',set:true}]};
    return {performed:true};
  };
  const {controls:[{ref}]}=await appAction(local,act('inspect'),run);
  assert.throws(()=>describe(local,act('press',{ref})));
  await assert.rejects(appAction(local,act('launch',{args:['x']}),run));
  await assert.rejects(appAction(local,act('exec'),run));
  const set=act('set',{ref,text:'text'});
  assert((await appAction(local,set,run)).performed);
  assert.equal(calls[1].target,'123');
  assert.equal(calls[1].control,'key');
  await assert.rejects(appAction(local,set,run),/STALE/);
  assert.equal(calls.length,2);
  const named=act('setNamed',{label:'Find',text:'search'});
  assert((await appAction(local,named,run)).performed);
  await assert.rejects(appAction(local,named,async a=>{
    const data=await run(a);data.items.push({...data.items[0]});return data;
  }),/AMBIGUOUS_CONTROL/);
});
test('actual native adapter rejects missing applications', {skip:!['win32','darwin'].includes(process.platform)},async()=>{
  await assert.rejects(nativeApp({op:'inspect',path:path.join(os.tmpdir(),'absent-'+randomUUID()+'.exe')}),/APP_UNAVAILABLE/);
});
test('desktop relay invokes local agent, grants, approval, cancellation and teardown',async t=>{
  const {local,temp,root}=fixture(t);
  const dir=path.join(temp,'registry');
  const relay=await startRelay({slot:12,desktop:true,dir,timeout:3000});
  const ctrl=new AbortController();
  const {promise,resolve}=Promise.withResolvers();
  let triggered=0;
  const approve=async ({action},signal)=>{
    triggered++;
    if(action.path==='cancel') {
      resolve();
      await delay(4000,null,{signal});
    }
    return action.path!=='deny';
  };
  const online=Promise.withResolvers();
  const agent=share({port:relay.port,code:relay.code,locals:[local],name:'Mac',signal:ctrl.signal,
    approve,interval:35,log:()=>online.resolve()}).catch(e=>{if(!ctrl.signal.aborted)throw e;});
  try {
    await Promise.race([online.promise,agent]);
    const {devices:[device]}=await invoke('devices_list',{},dir);
    assert.equal(device.grants[0].id,local.grant.id);
    assert(!JSON.stringify(device).includes(root));
    const call=(op,path,extra)=>invoke('device_files',{device:device.id,grant:local.grant.id,op,path,...extra},dir);
    await assert.rejects(invoke('device_snapshot',{device:device.id},dir));
    await assert.rejects(call('read','../outside'));
    await assert.rejects(call('mkdir','deny'),/DECLINED/);
    assert(!fs.existsSync(path.join(root,'deny')));
    await call('write','ok',{text:'test'});
    assert.equal((await call('read','ok')).result.text,'test');
    assert.equal(triggered,2);
    const result=assert.rejects(call('mkdir','cancel'),/disconnected/);
    await promise;
    ctrl.abort();
    await Promise.all([agent,result]);
    assert(!fs.existsSync(path.join(root,'cancel')));
    assert.deepEqual((await invoke('devices_list',{},dir)).devices,[]);
  } finally {
    ctrl.abort();
    await agent;
    await relay.close();
  }
});
