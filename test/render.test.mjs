import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash,randomUUID} from 'node:crypto';
import {startRelay} from '../relay.mjs';
import {panelRequest} from '../platform.mjs';
import {invoke} from '../mcp.mjs';
import {share} from '../desktop/session.mjs';
import {grantLocal} from '../desktop/files.mjs';
import {renderClient,blenderArgs} from '../desktop/render.mjs';
import {chunk,validateRender} from '../desktop/render-schema.mjs';

const digest=buf=>createHash('sha256').update(buf).digest('hex');
const magic=Buffer.from('89504e470d0a1a0a','hex');
const input=Buffer.alloc(chunk+37,42);
const image=Buffer.concat([magic,Buffer.alloc(chunk+17,7)]);
const terminal=['done','failed','cancelled'];
function temp(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'render-test-')));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true,maxRetries:3}));
  return dir;
}
function mockBlender(root){
  if(process.platform==='win32'){
    const file=path.join(root,'blender.exe');
    fs.writeFileSync(file,'fixture');
    return grantLocal(file,'blender');
  }
  if(process.platform==='darwin'){
    const app=path.join(root,'Blender.app');
    fs.mkdirSync(path.join(app,'Contents','MacOS'),{recursive:true});
    fs.writeFileSync(path.join(app,'Contents','MacOS','Blender'),'fixture');
    return grantLocal(app,'blender');
  }
  const mock=grantLocal(root,'folder');
  mock.grant={kind:'blender',id:mock.grant.id,label:'Blender'};
  return mock;
}
function fakeRender(exe,dir,frame,signal,progress){
  assert.deepEqual(fs.readFileSync(path.join(dir,'input.blend')),input);
  progress(50);
  fs.writeFileSync(path.join(dir,'image-'+String(frame).padStart(6,'0')+'.png'),image);
}
async function setup(t,{launch=fakeRender,approve=async()=>true,real,write=true}={}){
  const stop=new AbortController(),relays=[],clients=[],prompts=[],reports=[];
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'render-flow-')));
  t.after(async()=>{
    stop.abort();
    await Promise.allSettled(clients);
    await Promise.all(relays.map(r=>r.close()));
    fs.rmSync(root,{force:true,recursive:true,maxRetries:3});
  });
  const dir=path.join(root,'registry'),base=path.join(root,'project');
  fs.mkdirSync(dir);
  fs.mkdirSync(base);
  const scene=path.join(base,'camera.blend');
  if(real){
    execFileSync(real,['--background','--factory-startup','--disable-autoexec','--offline-mode','--python-exit-code','7',
      '--python-expr','import bpy; s=bpy.context.scene; s.render.engine="CYCLES"; s.cycles.samples=1; '+
        's.render.resolution_x=s.render.resolution_y=64; s.render.resolution_percentage=100; '+
        'bpy.ops.wm.save_as_mainfile(filepath='+JSON.stringify(scene)+')'],{windowsHide:true,timeout:90000,stdio:'pipe'});
  }else fs.writeFileSync(scene,input);
  async function connect(slot,name,local,run){
    const relay=await startRelay({dir,desktop:true,slot,renderInterval:20,ttl:20000});
    relays.push(relay);
    const ready=Promise.withResolvers();
    const connection=new AbortController();
    const client=share({...relay,name,signal:AbortSignal.any([stop.signal,connection.signal]),interval:12,
      locals:[local],launch:run,notify:data=>reports.push(data),log(){},onReady:ready.resolve,
      approve:async({action},signal)=>{prompts.push(action.op);return approve(action,signal);}});
    clients.push(client);
    client.catch(ready.reject);
    await ready.promise;
    const {devices}=await invoke('devices_list',{},dir);
    return {device:devices.find(d=>d.name===name).id,disconnect:()=>connection.abort(),local};
  }
  const src=await connect(12,'Source',grantLocal(base,'folder',write));
  const renderer=await connect(13,'Renderer',real?grantLocal(process.platform==='darwin'?
    path.resolve(real,'../../..'):real,'blender'):mockBlender(root),real?undefined:launch);
  const request=args=>invoke('device_render',args,dir);
  const task={op:'submit',source:src.device,folder:src.local.grant.id,scene:'camera.blend',output:'out.png',device:'auto'};
  const submit=extra=>request({...task,...extra});
  const query=({job,device},op='status')=>request({job,device,op});
  async function wait(item,phases=terminal){
    const until=Date.now()+(real?90000:15000);
    while(true){
      const {result}=await query(item);
      if(phases.includes(result.phase))return result;
      if(terminal.includes(result.phase)||Date.now()>until)assert.fail(JSON.stringify(result));
      await delay(40);
    }
  }
  return {dir,base,submit,request,query,wait,task,renderer,connect,src,prompts,reports,root};
}

test('two relays, approvals, multi-chunk transfer, checksum, write-once result',async t=>{
  const x=await setup(t);
  const {workers}=await x.request({op:'workers'});
  assert.deepEqual(workers,[{device:x.renderer.device,name:'Renderer',pending:0,capacity:8}]);
  const job=await x.submit({frame:22});
  assert.equal(job.device,x.renderer.device);
  const result=await x.wait(job,['done']);
  assert.equal(result.sha256,digest(image));
  assert.deepEqual(x.prompts,['begin','save']);
  assert.ok(x.reports.some(r=>r?.frame===22&&r.progress===50));
  assert.deepEqual(fs.readFileSync(path.join(x.base,'out.png')),image);
  assert.equal(fs.statSync(path.join(x.base,'out.png')).nlink,1);
  assert.equal((await x.wait(await x.submit())).error,'OUTPUT_EXISTS');
  assert.equal(x.prompts.length,2);
  assert.deepEqual(fs.readdirSync(x.base).sort(),['camera.blend','out.png']);
  const {jobs}=await x.request({op:'list',device:job.device});
  assert.deepEqual(jobs.map(j=>j.phase),['done','failed']);
});
test('busy worker, automatic routing, queued and running cancellation, interactive requests',async t=>{
  let cancelled=false;
  const x=await setup(t,{launch:async(exe,dir,frame,signal)=>{
    try{await delay(30000,undefined,{signal});}finally{cancelled=signal.aborted;}
  }});
  const a=await x.submit();
  await x.wait(a,['rendering']);
  const b=await x.submit({output:'later.png',device:a.device});
  assert.equal(b.result.phase,'queued');
  await assert.rejects(x.submit({output:'later.png',device:a.device}),/already queued/);
  await invoke('device_files',{op:'list',path:'.',device:x.src.device,grant:x.task.folder},x.dir);
  const second=await x.connect(14,'Second',x.renderer.local,fakeRender);
  const c=await x.submit({output:'fast.png'});
  assert.equal(c.device,second.device);
  await x.wait(c,['done']);
  assert.equal((await x.query(b,'cancel')).result.phase,'cancelled');
  await x.query(a,'cancel');
  await x.wait(a,['cancelled']);
  assert.ok(cancelled);
  assert.deepEqual(fs.readdirSync(x.base).sort(),['camera.blend','fast.png']);
});
test('render and save decisions are independent and denial does not strand the worker',async t=>{
  let deny='begin';
  const x=await setup(t,{approve:async a=>a.op!==deny});
  assert.equal((await x.wait(await x.submit())).error,'DECLINED');
  deny='save';
  assert.equal((await x.wait(await x.submit())).error,'DECLINED');
  assert.deepEqual(fs.readdirSync(x.base),['camera.blend']);
  deny='';
  await x.wait(await x.submit(),['done']);
});
test('source disconnect cancels the active render without replay',async t=>{
  const stopped=Promise.withResolvers();
  const x=await setup(t,{launch:async(exe,dir,frame,signal)=>{
    try{await delay(30000,undefined,{signal});}finally{stopped.resolve(signal.aborted);}
  }});
  const item=await x.submit();
  await x.wait(item,['rendering']);
  x.src.disconnect();
  assert.equal((await x.wait(item)).error,'SOURCE_OFFLINE');
  assert.equal(await stopped.promise,true);
  assert.deepEqual(fs.readdirSync(x.base),['camera.blend']);
});
test('cancelling a pending prompt cannot start a late render',async t=>{
  const prompt=Promise.withResolvers();
  let started=false;
  const x=await setup(t,{launch:()=>{started=true;},approve:async(a,signal)=>{
    prompt.resolve();
    await delay(4000,undefined,{signal}).catch(()=>{});
    return true;
  }});
  const item=await x.submit();
  await prompt.promise;
  await x.query(item,'cancel');
  await x.wait(item,['cancelled']);
  assert.equal(started,false);
  assert.deepEqual(fs.readdirSync(x.base),['camera.blend']);
});
test('render only grant and strict task schema',async t=>{
  const x=await setup(t);
  for(const bad of [{frame:0},{frame:1.5},{scene:'../escape.blend'},{output:'run.exe'},{scene:'input.py'},
    {device:undefined},{device:x.src.device},{args:['--python']},{folder:x.renderer.local.grant.id}])
    await assert.rejects(x.submit(bad));
  await assert.rejects(invoke('device_app',{device:x.renderer.device,op:'launch',grant:x.renderer.local.grant.id},x.dir));
  const action={kind:'render',op:'begin',path:'camera.blend',size:1,grant:x.renderer.local.grant.id,
    client:'Source',job:randomUUID(),frame:1};
  assert.throws(()=>validateRender({...action,command:'other'},[x.renderer.local.grant]));
  assert.deepEqual(blenderArgs('input.blend','image-######',1),['--background','--factory-startup','--disable-autoexec',
    '--offline-mode','input.blend','--render-output','image-######','--render-format','PNG','--use-extension','1','--render-frame','1']);
  assert.deepEqual(x.prompts,[]);
});
test('read-only folder cannot receive rendered files',async t=>{
  const x=await setup(t,{write:false});
  await assert.rejects(x.submit(),/writable|updated client/);
});
test('changed input, invalid result hash and destination race never overwrite files',async t=>{
  const root=temp(t),local=grantLocal(root,'folder',true);
  const client=renderClient({signal:new AbortController().signal});
  const send=(op,extra={})=>client.execute(local,{kind:'render',grant:local.grant.id,job,op,...extra});
  const job=randomUUID();
  const file=path.join(root,'in.blend');
  fs.writeFileSync(file,input);
  const {version}=await send('source',{path:'in.blend',offset:0});
  fs.appendFileSync(file,'changed');
  await assert.rejects(send('source',{path:'in.blend',offset:chunk,version}),/SCENE_CHANGED/);
  const data=magic.toString('base64');
  const part={size:magic.length,path:'a.png',data,offset:0,sha256:digest(magic)};
  await send('save',{...part,sha256:digest(image)});
  await assert.rejects(send('publish'),/CHECKSUM_MISMATCH/);
  await send('save',part);
  fs.writeFileSync(path.join(root,'a.png'),'existing');
  await assert.rejects(send('publish'),/OUTPUT_EXISTS/);
  await client.close();
  assert.equal(fs.readFileSync(path.join(root,'a.png'),'utf8'),'existing');
  assert.deepEqual(fs.readdirSync(root).sort(),['a.png','in.blend']);
});
async function finishJob(x,item){
  for(let i=0;i<200;i++){
    const {result}=await invoke('device_tasks',{device:item.device,op:'status',job:item.job},x.dir);
    if(terminal.includes(result.phase))return result;
    await delay(50);
  }
  throw Error('Timeout');
}
test('file transfer from read-only source, empty file, digest and no overwrite',async t=>{
  const x=await setup(t,{write:false});
  const dest=path.join(x.root,'destination');
  fs.mkdirSync(dest);
  const to=grantLocal(dest,'folder',true);
  const d=await x.connect(14,'Target',to);
  const submit={device:d.device,op:'submit',source:x.src.device,from:x.task.folder,path:'camera.blend',to:to.grant.id,output:'copy.bin'};
  const transfer=extra=>invoke('device_transfer',{...submit,...extra},x.dir);
  for(const arg of [{output:'../escape'},{path:'../outside'},{source:d.device},{to:x.task.folder}])
    await assert.rejects(transfer(arg));
  const result=await finishJob(x,await transfer());
  assert.equal(result.phase,'done',JSON.stringify(result));
  assert.equal(result.sha256,digest(input));
  assert.deepEqual(fs.readFileSync(path.join(dest,'copy.bin')),input);
  assert.deepEqual(x.prompts,['receive']);
  assert.equal((await finishJob(x,await transfer())).error,'OUTPUT_EXISTS');
  fs.writeFileSync(path.join(x.base,'zero'),'');
  const queued=await transfer({path:'zero',output:'zero'});
  assert.equal((await finishJob(x,queued)).phase,'done');
  assert.equal(fs.statSync(path.join(dest,'zero')).size,0);
  const view=await invoke('devices_overview',{},x.dir);
  assert.equal(view.devices.length,3);
  assert.equal(view.jobs.length,3);
  assert.ok(!JSON.stringify(view).includes(x.root));
  await panelRequest(x.dir,{op:'disconnect',device:d.device});
  assert.equal((await invoke('devices_list',{},x.dir)).devices.length,2);
});
test('parallel workflows bind grants to their sessions before dispatch',async t=>{
  const x=await setup(t);
  const other=path.join(x.root,'other');
  fs.mkdirSync(other);
  const g=grantLocal(other,'folder',true);
  const second=await x.connect(14,'Other',g);
  const plan=(device,grant,path)=>({device,steps:[{kind:'files',op:'mkdir',grant,path}]});
  const first=plan(x.src.device,x.task.folder,'first'),last=plan(second.device,g.grant.id,'second');
  const send=jobs=>invoke('device_dispatch',{jobs},x.dir);
  await assert.rejects(send([first,first]));
  await assert.rejects(send([first,plan(second.device,x.task.folder,'outside')]));
  assert.equal((await invoke('devices_overview',{},x.dir)).jobs.length,0);
  const {jobs}=await send([first,last]);
  const results=await Promise.all(jobs.map(j=>finishJob(x,j)));
  assert.ok(results.every(j=>j.phase==='done'));
  assert.deepEqual(fs.readdirSync(other),['second']);
  assert.deepEqual(fs.readdirSync(x.base).sort(),['camera.blend','first']);
});
test('workflows prevalidate all steps, stop on failure, and cancel pending approval',async t=>{
  const prompt=Promise.withResolvers();
  const x=await setup(t,{approve:async(a,s)=>{
    if(a.path==='hold'){
      prompt.resolve();await delay(5000,undefined,{signal:s}).catch(()=>{});return true;
    }
    return a.path!=='deny';
  }});
  const step=(op,path,extra)=>({kind:'files',op,path,grant:x.task.folder,...extra});
  const task=steps=>invoke('device_tasks',{op:'submit',device:x.src.device,steps},x.dir);
  await assert.rejects(task([step('mkdir','wrong'),step('read','../no')]));
  const ok=await finishJob(x,await task([step('mkdir','new'),step('write','new/name',{text:'hello'}),step('read','new/name')]));
  assert.equal(ok.result.text,'hello');
  const detail=await panelRequest(x.dir,{op:'result',device:x.src.device,job:ok.id,kind:'task'});
  assert.equal(detail.result.result.text,'hello');
  assert.equal(ok.completed,3);
  const failed=await finishJob(x,await task([step('mkdir','deny'),step('mkdir','never')]));
  assert.equal(failed.error,'DECLINED');
  const pending=await task([step('mkdir','hold'),step('mkdir','also-never')]);
  await prompt.promise;
  const behind=await task([step('mkdir','queued')]);
  for(const item of [behind,pending]){
    await panelRequest(x.dir,{op:'cancel',kind:'task',device:item.device,job:item.job});
    assert.equal((await finishJob(x,item)).phase,'cancelled');
  }
  await delay(100);
  assert.deepEqual(fs.readdirSync(x.base).sort(),['camera.blend','new']);
  const view=await panelRequest(x.dir,{op:'overview'});
  assert.equal(view.jobs.length,4);
  assert.ok(!JSON.stringify(view).includes('hello'));
});
test('Blender CLI smoke test with two relays and a real Cycles frame',{skip:!process.env.BLENDER_BIN,timeout:200000},async t=>{
  const x=await setup(t,{real:process.env.BLENDER_BIN});
  const result=await x.wait(await x.submit(),['done']);
  const png=fs.readFileSync(path.join(x.base,'out.png'));
  assert.ok(png.subarray(0,8).equals(magic));
  assert.equal(png.readUInt32BE(16),64);
  assert.equal(png.readUInt32BE(20),64);
  assert.equal(digest(png),result.sha256);
  t.diagnostic('64x64 PNG returned, '+png.length+' bytes, checksum verified');
});

function frames(x,second){
  return {op:'frames',source:x.src.device,folder:x.task.folder,scene:x.task.scene,
    output:'clip-####.png',first:7,last:10,workers:[x.renderer.device,second.device]};
}
test('frame batch preflight, two concurrent workers, scoped monitoring, disconnection and write-once PNGs',async t=>{
  const x=await setup(t);
  const second=await x.connect(14,'Second',x.renderer.local,fakeRender);
  const plan=frames(x,second);
  const panel=args=>panelRequest(x.dir,args);
  const profile=await panel({op:'createAgent',name:'Render',hours:1,mode:'operate',sessions:[x.src.device,...plan.workers]});
  const partial=await panel({op:'createAgent',name:'Other',hours:1,mode:'operate',sessions:plan.workers});
  const send=(args,agent=profile.id)=>invoke('device_batch',args,x.dir,false,agent);
  await assert.rejects(send(plan,partial.id));
  for(const bad of [{workers:[]},{workers:[second.device,second.device]},{workers:[x.src.device]},
    {output:'../out#.png'},{first:0},{last:6},{last:23},{last:75},{output:'foo.png'},{output:'x#-#.png'},
    {output:'#/foo.png'},{scene:'camera.py'},{source:second.device},{owner:profile.id}]){
    await assert.rejects(send({...plan,...bad}));
  }
  assert.equal((await panel({op:'overview'})).jobs.length,0);
  const {batch,jobs,accepted,unconfirmed}=await send(plan);
  assert.equal(accepted,4);assert.equal(unconfirmed,0);
  assert.deepEqual(jobs.map(j=>j.device),[...plan.workers,...plan.workers]);
  assert.deepEqual(jobs.map(j=>j.frame),[7,8,9,10]);
  assert.equal(jobs[0].output,'clip-0007.png');
  await assert.rejects(send({op:'cancel',batch},partial.id));
  await assert.rejects(invoke('device_render',{op:'status',device:jobs[0].device,job:jobs[0].job},x.dir,false,partial.id));
  const results=await Promise.all(jobs.map(j=>x.wait(j,['done'])));
  assert.deepEqual(results.map(r=>!!r.reused),[false,false,true,true]);
  for(const r of results){
    assert.equal(r.batch,batch);
    assert.equal(r.sha256,digest(image));
    assert.deepEqual(fs.readFileSync(path.join(x.base,r.output)),image);
  }
  const status=await send({op:'status',batch});
  assert.equal(status.jobs.length,4);
  assert.equal(status.incomplete,false);
  assert.ok(status.jobs.every(j=>j.phase==='done'));
  await assert.rejects(panel({...plan,last:7}),/OUTPUT_EXISTS/);
  assert.equal((await panel({op:'overview'})).jobs.length,4);
  await panel({op:'disconnect',device:second.device});
  const lost=await send({op:'status',batch});
  assert.equal(lost.incomplete,true);
  assert.equal(lost.jobs.length,2);
  assert.equal(lost.expected,4);
});
test('desktop batch cancel reaches queued and running frames on both workers',async t=>{
  const launch=async (exe,dir,frame,signal)=>delay(20000,null,{signal});
  const x=await setup(t,{launch});
  const second=await x.connect(14,'Second',x.renderer.local,launch);
  const {batch,jobs}=await panelRequest(x.dir,frames(x,second));
  await Promise.all(jobs.slice(0,2).map(j=>x.wait(j,['rendering'])));
  const result=await panelRequest(x.dir,{op:'cancelBatch',batch});
  assert.ok(!result.incomplete);
  assert.ok(result.jobs.every(j=>['cancelling','cancelled'].includes(j.phase)));
  await Promise.all(jobs.map(j=>x.wait(j,['cancelled'])));
  assert.deepEqual(fs.readdirSync(x.base),['camera.blend']);
});
test('real Blender PNG series over two independent worker relays',{skip:!process.env.BLENDER_BIN,timeout:300000},async t=>{
  const x=await setup(t,{real:process.env.BLENDER_BIN});
  const second=await x.connect(14,'Second',x.renderer.local);
  const plan={...frames(x,second),last:9};
  const {jobs}=await invoke('device_batch',plan,x.dir);
  assert.deepEqual(jobs.map(j=>j.device),[...plan.workers,plan.workers[0]]);
  const framesDone=await Promise.all(jobs.map(j=>x.wait(j,['done'])));
  assert.equal(framesDone[2].reused,true);
  for(const item of framesDone){
    const png=fs.readFileSync(path.join(x.base,item.output));
    assert.ok(png.subarray(0,8).equals(magic));
    assert.equal(png.readUInt32BE(16),64);
    assert.equal(png.readUInt32BE(20),64);
    assert.equal(item.sha256,digest(png));
    t.diagnostic('Frame '+item.frame+' verified, '+png.length+' bytes');
  }
});

test('a source edit between frames prevents rendering another frame from the cached scene',async t=>{
  let count=0;
  const x=await setup(t,{launch:(...args)=>{
    count++;
    fakeRender(...args);
    fs.appendFileSync(path.join(x.base,'camera.blend'),'changed');
  }});
  const {jobs}=await panelRequest(x.dir,{...frames(x,x.renderer),workers:[x.renderer.device],last:8});
  await x.wait(jobs[0],['done']);
  assert.equal((await x.wait(jobs[1],['failed'])).error,'SCENE_CHANGED');
  assert.equal(count,1);
  assert.deepEqual(fs.readdirSync(x.base).sort(),['camera.blend','clip-0007.png']);
});

test('worker verifies cached input against the original digest, then cleans up the private directory',async t=>{
  const local=mockBlender(temp(t));
  const signal=new AbortController().signal;
  let count=0,previous;
  const client=renderClient({signal,launch:(...args)=>{
    count++;previous=args[1];
    fakeRender(...args);
    fs.writeFileSync(path.join(previous,'input.blend'),Buffer.alloc(input.length,2));
  }});
  t.after(()=>client.close());
  const batch=randomUUID();
  let job=randomUUID();
  const send=(op,extra={})=>client.execute(local,{kind:'render',op,grant:local.grant.id,job,...extra});
  const begin={path:'scene.blend',client:'Origin',frame:1,size:input.length,batch};
  const phase=async()=>{
    for(let n=0;n<300;n++){
      const s=await send('status');
      if(['failed','ready'].includes(s.phase))return s;
      await delay(10);
    }
    assert.fail('Worker timeout');
  };
  await send('begin',begin);
  for(let i=0;i<input.length;i+=chunk)await send('upload',{offset:i,data:input.subarray(i,i+chunk).toString('base64')});
  await send('run',{sha256:digest(input)});
  assert.equal((await phase()).phase,'ready');
  await send('dispose',{retain:true});
  assert.ok(!fs.existsSync(previous));
  job=randomUUID();
  assert.equal((await send('begin',{...begin,frame:2})).reused,true);
  await send('run',{sha256:digest(input)});
  assert.equal((await phase()).error,'CHECKSUM_MISMATCH');
  assert.equal(count,1);
  await send('dispose');
});
