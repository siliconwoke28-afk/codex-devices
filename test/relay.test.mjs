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
test('stdio EOF releases a pending MCP request without waiting for its device timeout',{timeout:20000},async t=>{
  const {post,relay,dir}=await setup(t,16,{timeout:30000,ttl:30000});
  const child=spawn(process.execPath,[path.join(import.meta.dirname,'../mcp.mjs')],{
    windowsHide:true,env:{...process.env,CODEX_DEVICES_DIR:dir}
  });
  const closed=once(child,'close');
  const send=data=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
  try {
    const {device,key}=await post('/pair',info);
    send({id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'pipe',version:'1'}}});
    await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)});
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
