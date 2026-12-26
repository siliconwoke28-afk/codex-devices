import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { startRelay } from '../relay.mjs';
import { discover,invoke } from '../mcp.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const origin='chrome-extension://'+'a'.repeat(32);
const info={name:'办公室',site:'https://example.com'};
async function setup(t,slot,opts={}) {
  const dir=opts.dir || await fs.mkdtemp(path.join(os.tmpdir(),'device-test-'));
  if (!opts.dir) t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const relay=await startRelay({dir,slot,...opts});
  const post=async(route,data={},secret=relay.code,from=origin) => {
    const response=await fetch('http://127.0.0.1:'+relay.port+route,{method:'POST',headers:{
      'Content-Type':'application/json',Authorization:'Bearer '+secret,Origin:from
    },body:JSON.stringify(data)});
    return {status:response.status,...await response.json()};
  };
  return {dir,post,relay};
}
test('one use pairing, origin checks, forbidden action, revocation', async t=>{
  const {dir,post,relay}=await setup(t,15);
  try {
    assert.equal((await post('/pair',info,relay.code,'https://example.com')).status,403);
    assert.equal((await post('/pair',info,'bad')).status,403);
    assert.equal((await post('/pair',{...info,site:'file:///C:/'})).status,400);
    const {key,device}=await post('/pair',info);
    assert.equal((await post('/pair',info)).status,403);
    assert.equal((await post('/poll',{},key,'chrome-extension://'+'b'.repeat(32))).status,403);
    assert.equal((await post('/status',{},key)).status,409);
    assert.equal((await post('/action',{},key)).status,409);
    await assert.rejects(invoke('device_click',{device:device.id,ref:'body'},dir),/reference/);
    await assert.rejects(invoke('device_eval',{device:device.id},dir),/Invalid/);
    await assert.rejects(invoke('device_snapshot',{device:device.id,extra:'foo'},dir),/Invalid/);
    assert.equal((await post('/stop',{},key)).stopped,true);
    assert.equal((await post('/poll',{},key)).status,403);
    assert.deepEqual(await discover(dir),[]);
    await assert.rejects(invoke('device_snapshot',{device:device.id},dir),/offline/);
  } finally {await relay.close();}
});
test('two same-name machines, actual MCP stdio, single delivery, no cross-routing',async t=>{
  const a=await setup(t,15);
  t.after(()=>a.relay.close());
  const b=await setup(t,16,{dir:a.dir});
  const client=new Client({name:'devices-test',version:'1'});
  try {
    const first=await a.post('/pair',info), second=await b.post('/pair',info);
    await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(import.meta.dirname,'../mcp.mjs')],env:{CODEX_DEVICES_DIR:a.dir}}));
    assert((await client.listTools()).tools.some(tool=>tool.name==='device_render'));
    const panel=spawn(process.execPath,[path.join(import.meta.dirname,'../relay.mjs'),'panel'],{
      env:{...process.env,CODEX_DEVICES_DIR:a.dir},windowsHide:true,stdio:['pipe','pipe','ignore']});
    let answer='';
    panel.stdout.on('data',b=>{answer+=b;});
    const stopped=once(panel,'close');
    panel.stdin.end(JSON.stringify({op:'overview'})+'\n');
    await stopped;
    const overview=JSON.parse(answer).result;
    assert.equal(overview.devices.length,2);
    assert(!answer.includes(first.key));
    const {resources}=await client.listResources();
    const data=await client.readResource({uri:resources[0].uri});
    assert.equal(JSON.parse(data.contents[0].text).devices.length,2);
    const limited=new Client({name:'independent-mcp-app',version:'1'});
    try{
      await limited.connect(new StdioClientTransport({command:process.execPath,args:[path.join(import.meta.dirname,'../mcp.mjs'),'--read-only'],env:{CODEX_DEVICES_DIR:a.dir}}));
      const {tools}=await limited.listTools();
      assert.ok(tools.every(t=>t.annotations.readOnlyHint));
      assert.ok(!tools.find(t=>t.name==='device_transfer'));
      assert.equal((await limited.callTool({name:'device_tasks',arguments:{op:'list',device:first.device.id}})).isError,true);
      assert.equal((await limited.callTool({name:'device_files',arguments:{op:'write'}})).isError,true);
      assert.equal(JSON.parse((await limited.callTool({name:'devices_overview',arguments:{}})).content[0].text).devices.length,2);
    }finally{await limited.close();}
    const listed=await client.callTool({name:'devices_list',arguments:{}});
    assert.deepEqual(JSON.parse(listed.content[0].text).devices,[first.device,second.device]);
    assert(!listed.content[0].text.includes(second.key));
    const work=client.callTool({name:'device_snapshot',arguments:{device:second.device.id}});
    let msg;
    for(let i=0;i<40;i++) {
      msg=await b.post('/poll',{},second.key);
      if(msg.id) break;
      await delay(50);
    }
    assert.equal(msg.action.kind,'snapshot');
    assert.equal((await a.post('/poll',{},first.key)).id,null);
    assert.equal((await b.post('/poll',{},second.key)).action,undefined);
    await assert.rejects(invoke('device_snapshot',{device:second.device.id},a.dir),/busy/);
    assert.equal((await a.post('/result',{id:msg.id,ok:true},first.key)).status,409);
    await b.post('/result',{id:msg.id,ok:true,result:{text:'success'}},second.key);
    assert.equal(JSON.parse((await work).content[0].text).result.text,'success');
    assert.equal((await b.post('/result',{id:msg.id,ok:true},second.key)).status,409);
  } finally {await client.close();await b.relay.close();await a.relay.close();}
});
test('stdio EOF releases a pending MCP request without waiting for its device timeout',{timeout:45000},async t=>{
  const {post,relay,dir}=await setup(t,16,{timeout:30000,ttl:40000});
  const child=spawn(process.execPath,[path.join(import.meta.dirname,'../mcp.mjs')],{
    windowsHide:true,env:{...process.env,CODEX_DEVICES_DIR:dir}
  });
  const closed=once(child,'close');
  const send=data=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
  try {
    const {device,key}=await post('/pair',info);
    send({id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'pipe',version:'1'}}});
    // Allow cold SDK startup on loaded Windows machines. The independent 3.5 s EOF deadline below still applies.
    await once(child.stdout,'data',{signal:AbortSignal.timeout(30000)});
    send({method:'notifications/initialized'});
    send({id:2,method:'tools/call',params:{name:'device_snapshot',arguments:{device:device.id}}});
    let msg;
    for(let i=0;i<80;i++){
      msg=await post('/poll',{},key);
      if(msg.id)break;
      await delay(50);
    }
    assert.equal(msg.action?.kind,'snapshot');
    child.stdin.end();
    const result=await Promise.race([closed,delay(3500,null,{ref:false})]);
    assert.deepEqual(result,[0,null]);
  } finally {
    if(child.exitCode===null)child.kill();
    await relay.close();
  }
});
test('timeouts and disconnect cancel pending requests',async t=>{
  const {post,relay,dir}=await setup(t,16,{timeout:1200,ttl:5000});
  try {
    const {device,key}=await post('/pair',info);
    await assert.rejects(invoke('device_snapshot',{device:device.id},dir),/Timed out/);
    assert.equal((await post('/poll',{},key)).id,null);
    const work=assert.rejects(invoke('device_snapshot',{device:device.id},dir),/disconnected/);
    let pending;
    for(let i=0;i<80;i++){
      pending=await post('/poll',{},key);
      if(pending.id)break;
      await delay(25);
    }
    assert.equal(pending.action?.kind,'snapshot');
    await post('/stop',{},key);
    await work;
  } finally {await relay.close();}
});
test('missing heartbeat expires device identity',async t=>{
  const {post,relay,dir}=await setup(t,16,{ttl:100});
  try {
    const {key}=await post('/pair',info);
    await delay(190);
    assert.deepEqual(await discover(dir),[]);
    assert.equal((await post('/poll',{},key)).status,403);
  } finally {await relay.close();}
});

test('MCP profiles scope tools, resources and jobs and recheck live revocation on both clients',async t=>{
  const {panelRequest}=await import('../platform.mjs');
  const a=await setup(t,15,{ttl:60000}),b=await setup(t,16,{dir:a.dir,ttl:60000});
  t.after(()=>Promise.all([a.relay.close(),b.relay.close()]));
  const {device}=await a.post('/pair',info),other=(await b.post('/pair',info)).device;
  const panel=args=>panelRequest(a.dir,args);
  const spec={op:'createAgent',name:'助手',sessions:[device.id],mode:'read',hours:1};
  for(const bad of [{name:'\n'},{mode:'admin'},{sessions:[]},{sessions:[device.id,device.id]},
    {sessions:[device.id.slice(0,-9)]},{hours:0},{hours:99},{sessions:['*']}]){
    await assert.rejects(panel({...spec,...bad}));
  }
  const reader=await panel(spec),author=await panel({...spec,mode:'operate',hours:24});
  assert.equal((await panel({op:'agents'})).agents.length,2);
  const launch=async ({id})=>{
    const {entry}=await panel({op:'agentConfig',id});
    const client=new Client({name:'MCP peer',version:'1'});
    await client.connect(new StdioClientTransport({...entry,env:{CODEX_DEVICES_DIR:a.dir}}));
    t.after(()=>client.close());
    return client;
  };
  const [read,write]=await Promise.all([launch(reader),launch(author)]);
  const call=(client,name,args={})=>client.callTool({name,arguments:args});
  const data=async(...args)=>{
    const r=await call(...args);
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  assert.ok(!(await read.listTools()).tools.some(t=>t.name==='device_batch'));
  assert.ok((await write.listTools()).tools.some(t=>t.name==='device_batch'));
  assert.equal((await call(read,'device_click',{device:device.id})).isError,true);
  assert.deepEqual((await data(write,'devices_list')).devices.map(d=>d.id),[device.id]);
  const uri='devices://sessions/online';
  assert.equal(JSON.parse((await read.readResource({uri})).contents[0].text).devices.length,1);
  assert.equal((await call(write,'device_snapshot',{device:other.id})).isError,true);
  const submit={device:device.id,op:'submit',steps:[{kind:'snapshot'}]};
  const mine=await data(write,'device_tasks',submit);
  const theirs=await invoke('device_tasks',submit,a.dir);
  const list=await data(write,'device_tasks',{op:'list',device:device.id});
  assert.deepEqual(list.jobs.map(j=>j.id),[mine.job]);
  assert.equal((await data(read,'devices_overview')).jobs.length,0);
  assert.equal((await data(write,'devices_overview')).jobs.length,1);
  assert.equal((await panel({op:'overview'})).jobs.length,2);
  for(const op of ['status','cancel'])assert.equal((await call(write,'device_tasks',{op,device:device.id,job:theirs.job})).isError,true);
  await data(write,'device_tasks',{op:'cancel',device:device.id,job:mine.job});
  await panel({op:'revokeAgent',id:author.id});
  assert.equal((await call(write,'devices_list')).isError,true);
  await assert.rejects(write.listTools());
  await assert.rejects(write.listResources());
  await assert.rejects(write.readResource({uri}));
  await assert.rejects(panel({op:'agentConfig',id:author.id}));
  assert.equal((await data(read,'devices_list')).devices.length,1);
  await a.relay.close();
  const replacement=await setup(t,15,{dir:a.dir});
  t.after(()=>replacement.relay.close());
  assert.notEqual((await replacement.post('/pair',info)).device.id,device.id);
  assert.equal((await data(read,'devices_list')).devices.length,0);
  await fs.writeFile(path.join(a.dir,'agents',reader.id+'.json'),JSON.stringify({...reader,expires:Date.now()-1}));
  assert.equal((await call(read,'devices_list')).isError,true);
  assert.deepEqual((await panel({op:'agents'})).agents,[]);
  await assert.rejects(panel({op:'revokeAgent',id:'../registry'}));
});

test('MCP workstation JSON uses pinned SSH without forwarding, secrets or unvalidated arguments',async()=>{
  const {agentSshEntry}=await import('../gui/fleet.mjs');
  const {mcpEntry}=await import('../agents.mjs');
  const {spawnSync}=await import('node:child_process');
  const id=crypto.randomUUID(),host={dir:path.join(os.tmpdir(),'Test Host'),target:'desktop',relay:'C:\\Tools\\relay.mjs'};
  const {args}=agentSshEntry(host,id);
  assert.ok(args.includes('-T')&&args.includes('ClearAllForwardings=yes')&&!args.includes('-L'));
  assert.ok(args.includes('UserKnownHostsFile="'+path.join(host.dir,'host.pub').replaceAll('\\','/')+'"'));
  assert.equal(args.at(-1),'cmd.exe /d /c node.exe "C:\\Tools\\mcp.mjs" --agent '+id);
  assert.throws(()=>agentSshEntry(host,id+' & something'));
  assert.throws(()=>agentSshEntry({...host,dir:'%x%'},id));
  assert.throws(()=>agentSshEntry({...host,target:'-ProxyCommand=foo'},id));
  const entry=mcpEntry(id,true),run=args=>spawnSync(process.execPath,[entry.args[0],'--config',...args],{encoding:'utf8',windowsHide:true});
  assert.deepEqual(JSON.parse(run(['--agent',id,'--read-only']).stdout).mcpServers.codex_devices,entry);
  for(const bad of [[],['bad'],[id,'--agent',id]])assert.notEqual(run(['--agent',...bad]).status,0);
});

test('real panel process, two-session dispatch, queued action behind interactive call and exported MCP client',async t=>{
  const {fleetConnection}=await import('../gui/fleet.mjs');
  const a=await setup(t,15,{ttl:60000}),b=await setup(t,16,{dir:a.dir,ttl:60000});
  const A=await a.post('/pair',info),B=await b.post('/pair',info);
  const env={CODEX_DEVICES_DIR:a.dir};
  const panel=fleetConnection({target:'test-host'},(command,args,opts)=>{
    assert.equal(args.at(-2),'test-host');
    assert.ok(args.at(-1).endsWith('relay.mjs" panel'));
    return spawn(process.execPath,[path.join(import.meta.dirname,'../relay.mjs'),'panel'],{...opts,env:{...process.env,...env}});
  });
  const client=new Client({name:'Example stdio agent',version:'1.0.0'});
  t.after(async()=>{panel.close();await client.close();await Promise.all([a.relay.close(),b.relay.close()]);});
  const request=args=>panel.request(args);
  const {devices,management}=await request({op:'overview'});
  assert.equal(management,1);
  const {id}=await request({op:'createAgent',name:'Panel client',mode:'operate',sessions:devices.map(d=>d.id),hours:1});
  const {entry}=await request({op:'agentConfig',id});
  await client.connect(new StdioClientTransport({...entry,env}));
  const list=await client.callTool({name:'devices_list',arguments:{}});
  assert.equal(JSON.parse(list.content[0].text).devices.length,2);
  const next=async (peer,session)=>{
    for(let i=0;i<80;i++){
      const msg=await peer.post('/poll',{},session.key);
      if(msg.action)return msg;
      await delay(30);
    }
    assert.fail('Action did not arrive');
  };
  const complete=(peer,session,id,text)=>peer.post('/result',{id,ok:true,result:{text}},session.key);
  const direct=client.callTool({name:'device_snapshot',arguments:{device:A.device.id}});
  const first=await next(a,A);
  const {jobs,batch,accepted}=await request({op:'dispatch',jobs:devices.map(d=>({device:d.id,steps:[{kind:'snapshot'}]}))});
  assert.equal(accepted,2);
  assert.equal((await a.post('/poll',{},A.key)).id,first.id);
  const parallel=await next(b,B);
  await complete(b,B,parallel.id,'parallel');
  await complete(a,A,first.id,'direct');
  assert.equal(JSON.parse((await direct).content[0].text).result.text,'direct');
  const second=await next(a,A);
  assert.notEqual(second.id,first.id);
  await complete(a,A,second.id,'queued');
  for(let i=0;i<60;i++){
    const {jobs}=await request({op:'overview'});
    if(jobs.length===2&&jobs.every(j=>j.phase==='done'&&j.batch===batch))break;
    await delay(20);
  }
  const mine=jobs.find(j=>j.device===A.device.id);
  const detail=await request({op:'result',device:mine.device,job:mine.job,kind:'task'});
  assert.equal(detail.result.result.text,'queued');
  const summary=await client.callTool({name:'devices_overview',arguments:{}});
  assert.equal(JSON.parse(summary.content[0].text).jobs.length,0);
  await request({op:'revokeAgent',id});
  assert.equal((await client.callTool({name:'devices_list',arguments:{}})).isError,true);
  await assert.rejects(request({op:'agentConfig',id}),/过期/);
});
