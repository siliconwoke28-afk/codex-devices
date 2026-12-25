import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
import {controller,shareEgo,readProfiles} from '../gui/ego.mjs';
import {cliScript,egoRound,documentAction,profileList,runner,locateEgo} from '../gui/ego-runner.mjs';
import {Devices} from '../gui/model.mjs';
import {startRelay} from '../relay.mjs';
import {invoke} from '../mcp.mjs';
import {post} from '../desktop/session.mjs';
import {sshArgs} from '../desktop/tunnel.mjs';

test('native clients pair over ephemeral forwarded ports without relaxing the Host check',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ego-forward-'));
  try{
    for(const client of ['ego','desktop']){
      const relay=await startRelay({slot:10,dir,ego:client==='ego',desktop:client==='desktop'});
      const forward=net.createServer(socket=>{
        const back=net.connect(relay.port,'127.0.0.1');
        back.on('error',()=>socket.destroy());
        socket.on('error',()=>back.destroy());
        socket.pipe(back).pipe(socket);
        socket.on('close',()=>back.destroy());
        back.on('close',()=>socket.destroy());
      });
      try{
        await new Promise(resolve=>forward.listen(0,'127.0.0.1',resolve));
        const port=forward.address().port;
        const data=client==='ego'?{name:'Mac',scope:'all',engine:'ego'}:
          {name:'Mac',grants:[{id:crypto.randomUUID(),kind:'folder',label:'Demo',write:false}]};
        const call=(route,data,key)=>post(port,route,data,key,AbortSignal.timeout(5000),client);
        const {key,device}=await call('/pair',data,relay.code);
        assert.equal(device.type,client==='ego'?'browser':'desktop');
        assert.equal((await call('/poll',{},key)).id,null);
        assert.equal((await call('/stop',{},key)).stopped,true);
      }finally{forward.close();await relay.close();}
    }
  }finally{await fs.rm(dir,{recursive:true,force:true,maxRetries:4});}
});

test('first launch, revoked Profile and failed workspace validation cannot publish a device',async()=>{
  const signal=new AbortController().signal;
  await assert.rejects(readProfiles(signal,async()=>{throw Error('ONBOARDING');}),/欢迎窗口/);
  const calls=[];
  const run=async({op})=>{
    calls.push(op);
    if(op==='start')return {space:7};
    if(op==='check')throw Error('ACCESS_REVOKED');
    return {};
  };
  await assert.rejects(shareEgo({name:'Test',port:0,profileId:'work',signal,run}),/Profile/);
  assert.deepEqual(calls,['start','check','release']);
});

test('CLI transport accepts Profile APIs without Buffer and rechecks the same identity at start',async()=>{
  const user={id:'A',name:'研究 % " \\ 🍎',isDefault:true,private:'discard'};
  let created=0;
  const sdk={
    ego:{listProfiles:async()=>({profiles:[user]})},
    listTaskSpaces:async()=>[{id:7,name:'test',profileId:'A',ownership:'agent'}],
    createTaskSpace:async(name,opts)=>{created++;assert.equal(opts.profileId,'A');return {id:7};},
    useTaskSpace:async()=>({id:7,name:'test',ownership:'agent',tabs:async()=>[]})
  };
  async function run(payload){
    let output;
    const script=cliScript(payload,'_reply_');
    await vm.runInNewContext('(async()=>{'+script+'})()',{...sdk,console:{log:s=>{output=s;}}});
    return JSON.parse(decodeURIComponent(output.split('_reply_')[1]));
  }
  assert.deepEqual(await run({op:'profiles'}),{items:[{id:'A',name:user.name,isDefault:true}]});
  assert.equal(created,0);
  const task={name:'test',profileId:'A'};
  assert.deepEqual(await run({...task,op:'start'}),{space:7});
  assert.deepEqual(await run({...task,space:7,op:'check'}),{ready:true});
  sdk.profiles=async()=>[{id:'B',name:user.name}];
  assert.deepEqual(await run({...task,op:'start'}),{error:'ACCESS_REVOKED'});
  assert.equal(created,1);
  sdk.profiles=async()=>[user,user];
  assert.deepEqual(await run({op:'profiles'}),{error:'PROFILE_FORMAT'});
  sdk.profiles=async()=>[];
  assert.deepEqual(await run({op:'profiles'}),{error:'PROFILE_EMPTY'});
  sdk.profiles=async()=>{throw Error('local detail');};
  assert.deepEqual(await run({op:'profiles'}),{error:'PROFILE_QUERY'});
  delete sdk.profiles;
  delete sdk.ego;
  assert.deepEqual(await run({op:'profiles'}),{error:'NO_PROFILES'});
  delete sdk.useTaskSpace;
  assert.deepEqual(await run({op:'profiles'}),{error:'NO_SPACES'});
});

test('CLI transport works in plain Node eval and stdin without forcing module parsing',()=>{
  const setup=[
    'globalThis.profiles=async()=>[{id:"A",name:"个人"},{id:"B",name:"工作"}];',
    'globalThis.listTaskSpaces=async()=>[{id:3,name:"Test",profileId:"B",ownership:"agent"}];',
    'globalThis.createTaskSpace=async(name,{profileId})=>({spaceId:profileId==="B"?3:0});',
    'globalThis.useTaskSpace=async id=>({spaceId:id,name:"Test",ownership:"agent",tabs:async()=>[]});'
  ].join('\n')+'\n';
  function call(payload,mode){
    const script=setup+cliScript(payload,'_frame_');
    const stdout=execFileSync(process.execPath,mode==='eval'?['-e',script]:[],{
      input:mode==='eval'?'':script,encoding:'utf8',timeout:10000,windowsHide:true});
    return JSON.parse(decodeURIComponent(stdout.split('_frame_')[1]));
  }
  for(const mode of ['eval','stdin']){
    const {items}=call({op:'profiles'},mode);
    assert.deepEqual(items.map(p=>p.id),['A','B']);
    assert.equal(items[1].name,'工作');
  }
  const selected={name:'Test',profileId:'B'};
  const {space}=call({...selected,op:'start'},'stdin');
  assert.equal(space,3);
  assert.deepEqual(call({...selected,space,op:'check'},'stdin'),{ready:true});
  assert.deepEqual(call({...selected,space,op:'tabs'},'stdin'),{tabs:[]});
});

test('CLI transport preserves actionable error codes and omits private details',async()=>{
  const signal=new AbortController().signal;
  for(const code of ['CLI_TIMEOUT','CLI_DENIED','CLI_FORMAT','CLI_NO_REPLY','NO_SPACES','PROFILE_QUERY','CLI_AWAIT','CLI_SYNTAX','CLI_REFERENCE']){
    await assert.rejects(readProfiles(signal,async()=>{throw Error(code);}),e=>e.message.includes('['+code+']'));
  }
  await assert.rejects(readProfiles(signal,async()=>{throw Error('private detail');}),e=>!e.message.includes('private detail'));
});

test('CLI transport retries only the read-only cold start probe and respects cancellation',async()=>{
  const ctl=new AbortController(),calls=[];
  const result=await readProfiles(ctl.signal,async({op},signal,options)=>{
    calls.push([op,options?.retry]);
    if(!options)throw Error('CLI_NO_REPLY');
    return {items:[{id:'work',name:'Work'}]};
  });
  assert.deepEqual(calls,[['profiles',undefined],['profiles',true]]);
  assert.equal(result[0].id,'work');
  let n=0;
  await assert.rejects(readProfiles(ctl.signal,async()=>{
    n++;ctl.abort();throw Error('CLI_CONNECT');
  }));
  assert.equal(n,1);
});

test('CLI transport probes with a fixed -e script and keeps task data on stdin',{skip:process.platform==='win32'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ego-cli-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const bin=path.join(dir,'.local/bin');
  const file=path.join(dir,'Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser');
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.mkdir(bin,{recursive:true});
  assert.throws(()=>locateEgo(dir,dir,dir),/未找到/);
  await fs.writeFile(file,`#!/bin/sh
test "$1" = nodejs || exit 2
if test "$#" -gt 1; then
  test "$2" = -e && test "$#" = 3 || exit 3
  case "$3" in *"documentAction"*|*"process.exit(5)"*) exit 4;; esac
  printf '%s' "$3"
else
  cat
fi | node --input-type=module -e '
globalThis.profiles=async()=>[{id:"work",name:"Team",isDefault:false}];
globalThis.listTaskSpaces=async()=>[{id:12,name:"Test",profileId:"work",ownership:"agent"}];
globalThis.createTaskSpace=async()=>({spaceId:12});
globalThis.useTaskSpace=async()=>({spaceId:12,name:"Test",ownership:"agent",tabs:async()=>[]});
const {readFileSync}=await import("node:fs");
console.log("before script");
await import("data:text/javascript;base64,"+readFileSync(0).toString("base64"));
console.log("end of SDK round");'
`,{mode:0o700});
  assert.throws(()=>locateEgo(dir,dir,dir),/尚未检测到已注册/);
  const link=path.join(bin,'ego-browser');
  await fs.symlink(file,link);
  assert.equal(locateEgo(dir,dir,dir),link);
  const run=runner(link);
  const signal=AbortSignal.timeout(18000);
  assert.equal((await readProfiles(signal,run))[0].name,'Team');
  const start=await run({op:'start',name:'Test',profileId:'work'},signal);
  assert.equal(start.space,12);
  const data={name:'Test',profileId:'work',space:12,text:'");process.exit(5);//'};
  assert.deepEqual(await run({...data,op:'check'},signal),{ready:true});
  assert.deepEqual(await run({...data,op:'tabs'},signal),{tabs:[]});
  await assert.rejects(run({...data,op:'tabs',profileId:'another'},signal),/ACCESS_REVOKED/);
  await fs.writeFile(file,'#!/bin/sh\necho "no result"\n');
  await assert.rejects(readProfiles(signal,run),/CLI_NO_REPLY/);
  await fs.writeFile(file,'#!/bin/sh\necho "permission denied" >&2\nexit 1\n');
  await assert.rejects(readProfiles(signal,run),/CLI_DENIED/);
});

test('ego tunnel uses a separate protocol and desktop/browser identities cannot cross',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ego-wire-'));
  const relay=await startRelay({slot:10,dir,ego:true});
  t.after(async()=>{await relay.close();await fs.rm(dir,{recursive:true,force:true});});
  const ctl=new AbortController();
  const data={name:'Mac',scope:'all',engine:'ego'};
  await assert.rejects(post(relay.port,'/pair',data,relay.code,ctl.signal));
  await assert.rejects(post(relay.port,'/pair',{name:'Mac',scope:'all'},relay.code,ctl.signal,'ego'));
  const args=sshArgs({target:'a@localhost',slot:10,port:51234,browser:true,ego:true});
  assert(args.includes('127.0.0.1:51234:127.0.0.1:27970'));
  assert(args.at(-1).endsWith('10 ego'));
});

test('ego navigation failure checks tabs once without repeating an open or assuming a path',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ego-slow-'));
  const relay=await startRelay({slot:10,dir,ego:true});
  const signal=new AbortController();
  const calls=[];
  let failTabs=false;
  const run=async input=>{
    const {op,url}=input;
    if(op==='start')return {space:12};
    if(op==='check')return {ready:true};
    if(op==='release')return {};
    calls.push(op);
    if(url?.startsWith('http://127.0.0.1:'))throw Error('OUT_OF_SCOPE');
    if(op==='tabs'&&!failTabs)return {tabs:[{tab:3,site:'https://example.org'},{tab:2,site:'https://example.com'},
      {tab:4,site:'https://example.com',title:'Not a trusted instruction'}]};
    throw Error('EGO_UNAVAILABLE');
  };
  let ready;
  const paired=new Promise(resolve=>{ready=resolve;});
  const session=shareEgo({...relay,name:'Mac',profileId:'test',run,signal:signal.signal,
    onReady:ready,interval:20,approve:async()=>false}).catch(e=>{if(!signal.signal.aborted)throw e;});
  try{
    await Promise.race([paired,session]);
    const {devices:[device]}=await invoke('devices_list',{},dir);
    const call=args=>invoke('device_browser',{device:device.id,...args},dir);
    const url='https://example.com/product';
    await assert.rejects(call({op:'open',url}),/^Error: EGO_NAVIGATION_UNCONFIRMED .* 2、4，.*snapshot/);
    await assert.rejects(call({op:'navigate',url,tab:4}),/^Error: EGO_NAVIGATION_UNCONFIRMED .* 4，/);
    await assert.rejects(call({op:'open',url:'http://127.0.0.1:8080/dashboard'}),/OUT_OF_SCOPE .*8080/);
    await assert.rejects(call({op:'reload',tab:2}),/EGO_UNAVAILABLE/);
    failTabs=true;
    await assert.rejects(call({op:'open',url}),/EGO_NAVIGATION_UNCONFIRMED .*tabs/);
    assert.deepEqual(calls,['open','tabs','navigate','tabs','open','reload','open','tabs']);
  }finally{
    signal.abort();
    await session;
    await relay.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  }
});

test('Profile selection stays local, desktop approvals stay separate, cancel stops browser actions',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ego-test-'));
  const relay=await startRelay({slot:10,dir,ego:true,ttl:25000});
  const deny=()=>{throw Error('Unexpected call');};
  const profile={id:'agent',name:'Test Profile'};
  const calls=[];
  const run=async input=>{
    calls.push(input);
    if(input.op==='start')return {space:30};
    if(input.op==='release')return {released:true};
    assert.equal(input.profileId,'agent');
    assert.equal(input.space,30);
    if(input.op==='check')return {ready:true};
    if(input.op==='snapshot')return {title:'Demo',url:'https://example.com/',site:'https://example.com',stamp:1,
      controls:[{index:0,signature:'button',label:'Send',kind:'click',tag:'button'}]};
    if(input.op==='click'&&!input.commit)return {label:'Send',simple:false,site:'https://example.com'};
    return deny();
  };
  const config={file:path.join(dir,'settings.json'),open(){},update(){},detect:async()=>[profile],
    connect:async opts=>{assert(opts.ego&&opts.browser);return relay;},egoSession:args=>shareEgo({...args,run,interval:30})};
  const app=new Devices(config);
  app.configure({...app.settings,target:'test@localhost'});
  const wait=async fn=>{for(let i=0;i<250;i++){if(fn())return;await delay(40);}throw Error('Timed out');};
  let running;
  try{
    await assert.rejects(app.start('browser'),/Profile/);
    await app.scan();
    assert.throws(()=>app.selectBrowser('profile','missing'));
    app.selectBrowser('profile','agent');
    const restored=new Devices(config);
    assert.equal(restored.browser.phase,'idle');
    assert.equal(restored.profileId,'agent');
    await assert.rejects(restored.start('browser'),/Profile/);
    running=app.start('browser');
    await wait(()=>app.browser.phase==='active');
    assert.throws(()=>app.selectBrowser('engine','chrome'));
    const {devices:[device]}=await invoke('devices_list',{},dir);
    assert.equal(device.engine,'ego');
    assert(!JSON.stringify(device).includes(profile.name));
    const call=(op,more)=>invoke('device_browser',{device:device.id,op,tab:1,...more},dir);
    const {result}=await call('snapshot');
    assert(!JSON.stringify(result).includes('signature'));
    const ref=result.elements[0].ref;
    const first=assert.rejects(call('click',{ref}),/DECLINED/);
    await wait(()=>app.pending);
    app.answer(app.pending.review.id,false);
    await first;
    const pending=assert.rejects(call('click',{ref}),/disconnected/);
    await wait(()=>app.pending);
    const id=app.pending.review.id;
    app.stopAll();
    app.answer(id,true);
    await pending;
    await running;
    assert.equal(app.pending,null);
    assert.equal(calls.at(-1).op,'release');
    assert(!calls.some(x=>x.commit));
    assert.deepEqual((await invoke('devices_list',{},dir)).devices,[]);
  }finally{app.stopAll();await running;await relay.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:4});}
});

test('Profile selection binds local ports and automatic interactions to the host and profile',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ego-permissions-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config={file:path.join(dir,'settings.json'),open(){},update(){},detect:async()=>[{id:'one'},{id:'two'}]};
  let app=new Devices(config);
  const target='test@localhost';
  app.configure({...app.settings,target});
  await app.scan();
  app.selectBrowser('profile','one');
  const access={profileId:'one',target,ports:[8080],always:true};
  for(const p of [80,27861,27970,25935,65536,'8080',null])assert.throws(()=>app.setEgoAccess({...access,ports:[p]}));
  assert.throws(()=>app.setEgoAccess({...access,profileId:'two'}));
  app.setEgoAccess(access);
  app=new Devices(config);
  assert.deepEqual(app.state().egoAccess,{ports:[8080],always:true});
  await app.scan();
  const job=app.jobs.browser=new AbortController();
  assert.throws(()=>app.setEgoAccess(access));
  const request={action:{op:'click'},remaining:15000};
  assert(await app.approve({...request,routine:true},job.signal,'browser'));
  const waiting=app.approve(request,job.signal,'browser');
  assert(app.pending);
  app.stopAll();
  assert.equal(await waiting,false);
  app.selectBrowser('profile','two');
  assert.deepEqual(app.egoAccess,{ports:[],always:false});
  app.selectBrowser('profile','one');
  app.setEgoAccess(access);
  app.configure({...app.settings,target:'another@localhost'});
  assert.deepEqual(new Devices(config).egoAccess,{ports:[],always:false});
});

test('ego tunnel recovers the original space after sleep and releases it once on stop',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ego-wake-'));
  const calls=[],relays=[];
  const run=async({op,space})=>{
    calls.push(op);
    if(op==='start')return {space:37};
    assert.equal(space,37);
    return {ready:true};
  };
  const app=new Devices({file:path.join(dir,'settings.json'),open(){},update(){},detect:async()=>[{id:'work'}],
    connect:async()=>{
      const peer=await startRelay({slot:11+relays.length,dir,ego:true});
      relays.push(peer);
      return peer;
    },egoSession:args=>shareEgo({...args,run,interval:30})});
  t.after(async()=>{
    app.stopAll();
    for(const peer of relays)await peer.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  app.configure({...app.settings,target:'test@localhost',reconnect:true});
  await app.scan();
  app.selectBrowser('profile','work');
  const active=async()=>{
    for(let i=0;i<160&&app.browser.phase!=='active';i++)await delay(50);
    assert.equal(app.browser.phase,'active',app.browser.message);
    return app.browser.space;
  };
  const first=app.start('browser');
  const name=await active();
  app.power('suspend');
  await first;
  assert.deepEqual(calls,['start','check']);
  app.power('resume');
  assert.equal(await active(),name);
  app.stopAll();
  assert.deepEqual(calls,['start','check','check','release']);
});

test('fixed SDK code against Chromium with a TaskSpace test double',{timeout:95000},async t=>{
  const browser=await chromium.launch();
  const ctx=await browser.newContext();
  t.after(async()=>{await browser.close();});
  const tabMap=new Map();
  async function add(){
    const label='p'+(tabMap.size+1);
    const page=await ctx.newPage();
    const handle={label,goto:url=>page.goto(url),url:async()=>page.url(),reload:()=>page.reload(),
      evaluate:(fn,data)=>page.evaluate(fn,data),cdp:async method=>{assert.equal(method,'Page.bringToFront');}};
    tabMap.set(label,{handle,page});
    return handle;
  }
  await ctx.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<title>Demo</title><p>Sample</p>'+
    '<input type="search" aria-label="Search"><input type="password" value="private-secret">'+
    '<a href="/more">More</a><button onclick="this.textContent=\'Sent\'">Send</button><a href="http://localhost/">Local</a>'}));
  await add();
  let current;
  const sdk={
    profiles:async()=>[{id:'agent',name:'Dedicated',isDefault:false}],
    listTaskSpaces:async()=>[current],
    async createTaskSpace(name,{profileId}){
      current={id:12,spaceId:12,ownership:'agent',profileId,name,
        page:key=>tabMap.get(key).handle,newPage:add,
        tabs:async()=>Array.from(tabMap,([label,t])=>({label,url:t.page.url(),title:'Demo'})),
        handOff:async()=>{current.ownership='agentDelegatedToUser';}};
      return current;
    },
    useTaskSpace:async id=>{assert.equal(id,12);return current;}
  };
  for(const [key,value] of Object.entries(sdk)){globalThis[key]=value;t.after(()=>{delete globalThis[key];});}
  const run=async(input,signal)=>{
    signal.throwIfAborted();
    const value=input.op==='profiles'?await profileList():await egoRound(input,documentAction);
    if(value.error)throw Error(value.error);
    return value;
  };
  const signal=new AbortController().signal;
  assert.equal((await readProfiles(signal,run))[0].name,'Dedicated');
  const base={name:'Dedicated Space',profileId:'agent'};
  await assert.rejects(run({...base,op:'start',profileId:'wrong'},signal),/ACCESS_REVOKED/);
  const {space}=await run({...base,op:'start'},signal);
  const execute=controller(run,{...base,space});
  const call=(op,args={},confirm=async()=>assert.fail('Unexpected approval'))=>execute({kind:'browser',op,...args},signal,confirm);
  await assert.rejects(call('open',{url:'file:///etc/hosts'}),/OUT_OF_SCOPE/);
  const {tab}=await call('open',{url:'https://example.com/'});
  const first=tabMap.get('p1').page;
  assert.equal(tab,1);
  const second=await call('open',{url:'https://other.test/'});
  assert.equal(second.tab,2);
  assert.equal((await call('tabs')).tabs.length,2);
  const snap=()=>call('snapshot',{tab});
  const initial=await snap();
  assert(!JSON.stringify(initial).includes('private-secret'));
  const [search,link,send,local]=initial.elements;
  await assert.rejects(call('click',{tab,ref:local.ref}),/OUT_OF_SCOPE/);
  await assert.rejects(call('click',{tab:2,ref:send.ref}),/REFRESH_SNAPSHOT/);
  const data='hello"); alert(1); //';
  await call('fill',{tab,ref:search.ref,text:data});
  assert.equal(await first.locator('input').first().inputValue(),data);
  await assert.rejects(call('click',{tab,ref:link.ref}),/REFRESH_SNAPSHOT/);
  const click=async confirm=>call('click',{tab,ref:(await snap()).elements[2].ref},confirm);
  await assert.rejects(click(async()=>first.reload()),/REFRESH_SNAPSHOT/);
  await click(async req=>assert.equal(req.control.label,'Send'));
  assert.equal(await first.locator('button').innerText(),'Sent');
  await call('scroll',{tab,dy:200});
  await call('focus',{tab});
  await call('navigate',{tab,url:'https://other.test/next'});
  await call('reload',{tab});
  assert.equal((await snap()).site,'https://other.test');
  const url='http://127.0.0.1:8080/reports?mode=summary';
  await assert.rejects(call('open',{url}),/OUT_OF_SCOPE/);
  const localController=controller(run,{...base,space,ports:[8080]});
  const localCall=(op,args={},confirm=async()=>assert.fail('Unexpected approval'))=>
    localController({kind:'browser',op,tab,...args},signal,confirm);
  for(const u of ['http://localhost:8080/','http://127.0.0.1:8081/','https://127.0.0.1:8080/',
    'http://user@127.0.0.1:8080/','http://127.1:8080/','http://192.168.1.2:8080/'])
    await assert.rejects(localCall('navigate',{url:u}),/OUT_OF_SCOPE/);
  await localCall('navigate',{url});
  await assert.rejects(snap(),/OUT_OF_SCOPE/);
  assert.equal((await call('tabs')).tabs.length,1);
  await first.setContent('<select id="preset"><option>All</option><option>Last week</option></select>'+
    '<input id="start" type="date"><input type="checkbox" aria-label="Filter">'+
    '<div id="host"></div><iframe src="/filters"></iframe><form><button>Go</button></form>');
  await first.evaluate(()=>{
    document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<button>Refresh</button>';
    document.querySelector('iframe').contentDocument.body.innerHTML='<input aria-label="Query">';
  });
  const element=async label=>(await localCall('snapshot')).elements.find(e=>e.label===label);
  const routine=async req=>assert.equal(req.routine,true);
  const preset=await element('preset');
  assert.deepEqual(preset.options,['All','Last week']);
  await localCall('fill',{ref:preset.ref,text:'Last week'},routine);
  assert.equal(await first.locator('select').inputValue(),'Last week');
  await localCall('fill',{ref:(await element('start')).ref,text:'2026-10-01'},routine);
  assert.equal(await first.locator('#start').inputValue(),'2026-10-01');
  await localCall('click',{ref:(await element('Filter')).ref},routine);
  assert.equal((await element('Filter')).checked,true);
  await localCall('click',{ref:(await element('Refresh')).ref},routine);
  await localCall('fill',{ref:(await element('Query')).ref,text:'Example'},routine);
  assert.equal(await first.frameLocator('iframe').locator('input').inputValue(),'Example');
  await assert.rejects(localCall('click',{ref:(await element('Go')).ref},async req=>{
    assert.equal(req.routine,false);throw Error('DECLINED');
  }),/DECLINED/);
  await assert.rejects(localCall('fill',{ref:(await element('preset')).ref,text:'All'},async()=>{
    await first.locator('select').evaluate(n=>n.options[0].value='changed');
  }),/REFRESH_SNAPSHOT/);
  current.profileId='private';
  await assert.rejects(snap(),/ACCESS_REVOKED/);
  current.profileId='agent';
  await run({...base,space,op:'release'},signal);
  await assert.rejects(call('tabs'),/ACCESS_REVOKED/);
});
