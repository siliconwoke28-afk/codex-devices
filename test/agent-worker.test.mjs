import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {acpAgent,localCli} from '../gui/acp.mjs';
import {workBuddy} from '../gui/workbuddy.mjs';
import {serveAgent,diagnostic} from '../gui/agent-worker.mjs';
import {Devices} from '../gui/model.mjs';
import {fleetConnection} from '../gui/fleet.mjs';
import {invoke} from '../mcp.mjs';

const root=path.resolve(import.meta.dirname,'..');
const fixture=path.join(import.meta.dirname,'acp-fixture.mjs');
const signal=()=>AbortSignal.timeout(60000);
const win=process.platform==='win32';
function fakeAcp(t){
  const launched=[],exits=[];
  const cli={start(cwd){
    const child=spawn(process.execPath,[fixture],{cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
    launched.push(child);
    exits.push(once(child,'close'));
    return child;
  }};
  const agent=acpAgent({cli,cwd:process.cwd()});
  t.after(async()=>{
    agent.stop();
    await Promise.all(exits);
  });
  return {agent,launched,exits};
}
test('ACP CLI discovery pins one local command and rejects missing or changed files',t=>{
  const parent=fs.mkdtempSync(path.join(os.tmpdir(),'cli with spaces-'));
  t.after(()=>fs.rmSync(parent,{force:true,recursive:true,maxRetries:4}));
  const name=path.join(parent,win?'traecli.exe':'traecli');
  fs.writeFileSync(name,'a',{mode:0o700});
  const cmd=localCli('trae',name);
  assert.equal(cmd.file,name);
  assert.equal(localCli('trae',undefined,{PATH:parent}).file,name);
  for(const key of ['TRAECLI_INSTALL_DIR','XDG_BIN_HOME','TRAEX_INSTALL_DIR'])
    assert.equal(localCli('trae',undefined,{PATH:'',[key]:parent}).file,name);
  assert.throws(()=>localCli('trae',path.join(parent,'TRAE SOLO CN.app')),/CLI_SELECTION/);
  assert.throws(()=>localCli('dsh',name));
  assert.throws(()=>localCli('trae','traecli'));
  assert.throws(()=>localCli('shell',process.execPath));
  fs.writeFileSync(name,'different');
  assert.throws(()=>cmd.start(parent),/CLI_CHANGED/);
});
test('real CLI process transport uses the TRAE and DSH switches and no prompt on argv',async t=>{
  const parent=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'agent commands-')));
  t.after(()=>fs.rmSync(parent,{force:true,recursive:true,maxRetries:4}));
  for(const [provider,name,flags] of [['trae','traecli','--permission-mode default acp serve'],['dsh','dsh','--profile acp']]){
    const command=path.join(parent,name+(win?'.cmd':''));
    const quoted=win?'@echo off\r\n@if not "%*"=="'+flags+'" exit /b 2\r\n@"'+process.execPath+'" "'+fixture+'"\r\n':
      '#!/bin/sh\n[ "$*" = "'+flags+'" ] || exit 2\nexec "'+process.execPath+'" "'+fixture+'"\n';
    fs.writeFileSync(command,quoted,{mode:0o700});
    const cli=localCli(provider,command);
    let exit;
    const agent=acpAgent({cli:{start(cwd){
      const child=cli.start(cwd);
      exit=once(child,'close');
      return child;
    }},cwd:parent});
    try{
      await agent.ready(signal());
      const prompt='中\n& echo test > nope | %PATH% $(echo nope)';
      assert.equal(await agent.run({message:{id:'turn',prompt},signal:signal()}),'回合1 · '+prompt);
    }finally{agent.stop();await exit;}
    assert.ok(!fs.existsSync(path.join(parent,'nope')));
  }
});
test('ACP stdio validates sessions, avoids private thoughts, isolates threads, and approves only once',async t=>{
  const {agent,launched}=fakeAcp(t);
  await agent.ready(signal());
  const run=(prompt,id,replyTo,permission)=>agent.run({message:{prompt,id,replyTo},signal:signal(),permission});
  assert.equal(await run('first','a'),'回合1 · first');
  assert.equal(await run('next','b','a'),'回合2 · next');
  assert.equal(launched.length,1);
  assert.equal(await run('new','c'),'回合1 · new');
  assert.equal(launched.length,2);
  let count=0;
  const permit=async details=>{assert.match(details,/echo hello/);count++;return true;};
  assert.equal(await run('permission','d','c',permit),'just-once');
  assert.equal(await run('foreign','e','d',permit),'cancelled');
  assert.equal(await run('permission','f','e',async()=>false),'cancelled');
  assert.equal(await run('terminal','g','f'),'-32601');
  assert.equal(count,1);
  await assert.rejects(run('old','h','b'),/CANNOT_CONTINUE/);
  for(const [prompt,reason] of [['protocol','ACP_PROTOCOL'],['eof','ACP_EXIT'],['limit','ACP_INCOMPLETE'],['long','REPLY_TOO_LARGE'],['auth','ACP_AUTH']])
    await assert.rejects(run(prompt,prompt),e=>e.message===reason);
  const abort=new AbortController();
  await assert.rejects(agent.run({message:{id:'abc',prompt:'hold'},signal:abort.signal,
    progress:s=>{if(s.includes('字符'))abort.abort();}}),/CANCELLED/);
});
const token='dummy-unit-test-token';
function server(mode='success'){
  const requests=[];
  let content;
  const request=async(url,init)=>{
    requests.push({url,method:init.method});
    assert.ok(url.startsWith('https://www.workbuddy.cn/openapi/v2/localassistant'));
    assert.equal(init.headers.Authorization,'Bearer '+token);
    assert.equal(init.redirect,'error');
    if(mode==='auth')return new Response('ignored',{status:403});
    const ok=data=>Response.json({code:0,data});
    if(url.endsWith('localassistant'))return ok({online:mode!=='offline'});
    if(init.method==='POST'){
      if(mode==='unknown')throw Error('sensitive body');
      const body=JSON.parse(init.body);
      assert.equal(body.msg_type,'text');
      assert.ok(body.content.startsWith('当前任务\n'));
      content=body.content.split('\n');
      return ok({message_id:'m & id'});
    }
    assert.ok(url.endsWith('message?message_id=m%20%26%20id'));
    if(mode==='malformed')return ok({});
    const assistant={message_id:'abc',role:'assistant',msg_type:'text',content:[content.at(-3)+'\n完成\n'+content.at(-1)]};
    const other={message_id:'def',role:'assistant',msg_type:'text',content:['unrelated private reply']};
    const extras={role:'assistant',msg_type:'permission',content:['internal'],attachments:[{value:'ignore'}]};
    if(mode==='unknown-reply')return ok({messages:[other]});
    if(mode==='race')return ok({messages:[assistant,{role:'user',message_id:'another',content:['private']}]});
    if(mode==='duplicate')return ok({messages:[assistant,assistant]});
    return ok({messages:[{message_id:'m & id',role:'user'},other,extras,assistant]});
  };
  return {request,requests};
}
test('WorkBuddy uses the official local-assistant cursor, checks reply boundary, and never retries a POST',async()=>{
  assert.throws(()=>workBuddy({token:'\r\nx'}));
  for(const [mode,error] of [['success'],['offline','WB_OFFLINE'],['auth','WB_AUTH'],['unknown','WB_UNCERTAIN'],
    ['race','WB_CONCURRENT'],['malformed','WB_PROTOCOL'],['duplicate','WB_UNMATCHED'],['unknown-reply','WB_UNMATCHED']]){
    const {request,requests}=server(mode);
    const assistant=workBuddy({token,request,interval:1});
    const result=assistant.run({message:{prompt:'当前任务'},signal:signal()});
    if(error)await assert.rejects(result,e=>e.message===error&&!diagnostic(e).includes(token));
    else assert.equal(await result,'完成');
    assert.ok(requests.filter(r=>r.method==='POST').length<=1);
    assert.ok(!JSON.stringify(requests).includes(token));
    assistant.stop();
  }
});

test('Codex → foreground worker → independent ACP process → Codex with approval and cancellation',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'foreground-'));
  const stop=new AbortController(),{agent}=fakeAcp(t);
  const changes=[],seen=[];
  let relayClosed;
  const open=(host,_,worker)=>fleetConnection(host,(command,args,opts)=>{
    const child=spawn(process.execPath,[path.join(root,'relay.mjs'),'worker'],{...opts,env:{...process.env,CODEX_DEVICES_DIR:dir}});
    relayClosed=once(child,'close');
    return child;
  },worker);
  const task=serveAgent({host:{target:'test-host'},provider:'trae',name:'Demo',hours:1,agent,
    approve:async({text,tool})=>{seen.push({text,tool});return text!=='decline';},signal:stop.signal,
    notify:s=>changes.push(s),open,interval:50}).catch(e=>{if(!stop.signal.aborted)throw e;});
  t.after(async()=>{stop.abort();await task;await relayClosed;await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});});
  async function until(fn){
    const end=Date.now()+30000;
    do{if(await fn())return;await delay(70);}while(Date.now()<end);
    assert.fail('Timed out awaiting state');
  }
  await until(()=>changes[0]);
  const channel=changes[0].id;
  const submit=async(prompt,replyTo)=>invoke('agent_send',{channel,prompt,requestId:randomUUID(),...(replyTo?{replyTo}:{})},dir);
  const status=async({id})=>invoke('agent_status',{id,wait:20},dir);
  const first=await submit('hello');
  assert.equal((await status(first)).result,'回合1 · hello');
  const second=await submit('permission',first.id);
  assert.equal((await status(second)).result,'just-once');
  assert.equal(seen.filter(o=>o.tool).length,1);
  assert.equal((await status(await submit('decline'))).result,'DECLINED');
  const waiting=await submit('hold');
  await until(()=>changes.some(x=>x.note==='正在回复 · 7 字符'));
  assert.equal((await invoke('agent_cancel',{id:waiting.id},dir)).phase,'cancelled');
  await until(()=>changes.some(x=>x.note==='任务已停止。'));
  assert.equal((await status(await submit('again'))).result,'回合1 · again');
  stop.abort();await task;
});
test('local agent state is ephemeral, automatic acceptance never approves an ACP tool and lock revokes',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agent-model-'));
  const file=path.join(dir,'choices.json');
  const app=new Devices({file,open(){},update(){}});
  app.configure({...app.settings,target:'test-host',keepLocked:true});
  t.after(()=>{app.stopAll();fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  const before=fs.readFileSync(file,'utf8');
  const launches=[];
  const serve=async opts=>{
    launches.push(opts);
    opts.notify({id:randomUUID(),phase:'ready',note:'ok'});
    await new Promise(resolve=>opts.signal.addEventListener('abort',resolve,{once:true}));
  };
  const start=provider=>app.startAgent({provider,agent:{token},auto:true,hours:1,name:'Test',label:'Agent'},serve);
  start('trae');start('dsh');start('workbuddy');
  assert.throws(()=>start('trae'));
  assert.equal(app.state().workers.length,3);
  assert.ok(!JSON.stringify(app.state()).includes(token));
  assert.throws(()=>app.configure({...app.settings,target:'another'}));
  const {approve,signal}=launches[0];
  assert.equal(await approve({text:'a'},signal),true);
  const answer=approve({text:'check tool',tool:true},signal);
  assert.equal(app.state().review.op,'agentTool');
  assert.equal(app.state().review.persist,undefined);
  app.power('lock-screen');
  assert.equal(await answer,false);
  assert.equal(app.ongoing(),false);
  assert.ok(launches.every(o=>o.signal.aborted));
  assert.throws(()=>start('trae'));
  app.power('unlock-screen');
  assert.equal(app.state().workers.length,0);
  assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('cancellation during local confirmation blocks delivery even when the user just approved',async()=>{
  let delivered=0;
  const stop=new AbortController(),msg={id:randomUUID(),prompt:'cancel before sending'};
  const agent={ready:async()=>{},run:async()=>{delivered++;return 'should not run';},stop(){}};
  let calls=0;
  const open=()=>({close(){},async request(args){
    if(args.op==='workerStart')return {id:randomUUID()};
    if(args.op==='receive'&&!calls++)return {message:msg};
    if(args.op==='check')return {phase:'cancelled'};
    if(args.op==='reply')throw Object.assign(Error(),{reason:'Message unavailable'});
    stop.abort();return {empty:true};
  }});
  await serveAgent({host:{},provider:'trae',agent,approve:async()=>true,notify(){},signal:stop.signal,open});
  assert.equal(delivered,0);
});
