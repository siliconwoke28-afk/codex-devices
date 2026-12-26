import {conversation,offline,channelErrors} from './channels.mjs';
import {validateDesktop,validateGrants} from './desktop/schema.mjs';
import http from 'node:http';
import {taskQueue,validateCopy,panelRequest} from './platform.mjs';
import {discover,request} from './peers.mjs';
import {scheduler,renderChannel,capable,validateTask} from './scheduler.mjs';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const registry = path.join(os.homedir(), '.codex-devices');
const token = () => randomBytes(32).toString('hex');
const validOrigin = /^chrome-extension:\/\/[a-p]{32}$/;
import {validateAction,webUrl} from './actions.mjs';
export {validateAction,browserOps} from './actions.mjs';
const fail = message => { throw new Error(message); };

// A slow goto can fail after the browser has already committed the page.
// The old client exposes origins only. Never assume the right path loaded.
function navigationError(action,tabs){
  const origin=new URL(action.url).origin;
  const matches=Array.isArray(tabs)?tabs.filter(t=>t?.site===origin&&Number.isSafeInteger(t.tab)&&t.tab>0&&
    (action.op==='open'||action.tab===t.tab)).map(t=>t.tab).slice(0,12):[];
  const detail=matches.length?'发现同站标签页 '+matches.join('、')+'，请用 snapshot 核实目标页面。':
    '请先用 tabs 查看，再用 snapshot 核实页面。';
  return 'EGO_NAVIGATION_UNCONFIRMED · 打开请求未确认，页面可能已加载。'+detail+'不要自动重复打开。';
}
async function readBody(req,large=false) {
  const chunks = [];
  let bytes = 0;
  for await (const part of req) {
    bytes += part.length;
    if (bytes > (large?2*1024*1024:256*1024)) fail('Request too large');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// One foreground SSH session owns one relay. Only the local MCP process
// receives the control secret. The extension exchanges a separate one-use code.
export async function startRelay({slot, desktop = false, ego = false, dir = registry, ttl = desktop||ego?12000:24000, timeout = 40000, renderInterval, onEnd, onPair}) {
  if(ego&&desktop)fail('Conflicting device modes');
  if (!Number.isInteger(slot) || slot < 1 || slot > 16) fail('Choose a device slot from 1 to 16');
  const port = 27960 + slot;
  const control = token();
  let code = randomBytes(10).toString('hex');
  const pairingEnds = Date.now() + (desktop ? 30000 : 5 * 60_000);
  let session, job, timer, idle, stopped = false;
  const file = path.join(dir, randomUUID() + '.json');
  async function findSource(id){
    const peer=(await discover(dir)).find(p=>p.device.id===id);
    if(!peer)return;
    return {device:peer.device,
      send:(action,signal)=>request(peer.entry,'/transfer',{device:id,action},65000,signal),
      online:async()=>{try{return (await request(peer.entry,'/status',{},5000)).device?.id===id;}catch{return false;}}};
  }
  function finish(result) {
    if (!job) return;
    const current = job;
    job = null;
    clearTimeout(current.timer);
    current.resolve(result);
    idle?.();
  }
  function perform(action,signal){
    signal.throwIfAborted();
    if(job)return Promise.resolve({error:'DEVICE_BUSY'});
    return new Promise(resolve=>{
      const cancel=()=>{if(job===pending)finish({error:'Caller disconnected'});};
      const pending=job={id:randomUUID(),action,deadline:Date.now()+timeout,delivered:false,resolve:value=>{
        signal.removeEventListener('abort',cancel);
        resolve(value);
      }};
      signal.addEventListener('abort',cancel,{once:true});
      pending.timer=setTimeout(expire,timeout+5);
    });
  }
  // Interactive calls and workflows share one device action channel. Let a
  // queued step wait for a direct action without ever retrying that action.
  async function queuedAction(action,signal){
    while(job){
      signal.throwIfAborted();
      await new Promise(resolve=>{
        idle=()=>{
          signal.removeEventListener('abort',idle);
          idle=undefined;
          resolve();
        };
        signal.addEventListener('abort',idle,{once:true});
      });
    }
    return perform(action,signal);
  }
  function disconnect() {
    finish({error:'Device disconnected. Check the device before retrying.'});
    if (session && !stopped && onEnd) setTimeout(onEnd,500);
    session?.tasks?.close();
    session?.scheduler?.close();
    session?.render?.close();
    session = null;
  }
  function expire() {
    if (session && Date.now() - session.seen > ttl) disconnect();
    if (code && Date.now() > pairingEnds && onEnd) { code=null; onEnd(); }
    if (job && Date.now() >= job.deadline) finish({error:job.navigation?navigationError(job.navigation):'Timed out. Check the device before retrying.'});
  }
  const server = http.createServer(async (req,res) => {
    const send = (data, status=200) => {
      if (!res.destroyed && !res.writableEnded) {
        res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'});
        res.end(JSON.stringify(data));
      }
    };
    try {
      if (stopped || req.method !== 'POST' || !['127.0.0.1:27861','127.0.0.1:'+port].includes(req.headers.host)
          || req.headers['content-type'] !== 'application/json') return send({error:'Forbidden'},403);
      const auth = req.headers.authorization;
      const origin = req.headers.origin;
      const isControl = !origin && auth === 'Bearer '+control;
      const allowed=desktop||ego ? !origin && req.headers['x-codex-device']===(ego?'ego':'desktop') : validOrigin.test(origin || '');
      if (!isControl && !allowed) return send({error:'Forbidden'},403);
      const large=desktop&&((isControl&&req.url==='/transfer')||
        (req.url==='/render/result'&&session&&auth==='Bearer '+session.key));
      const data = await readBody(req,large);
      expire();
      if (isControl) {
        if(req.url==='/status')return send({device:session?{...session.device,taskQueue:session.tasks.summary(),
          ...(session.scheduler?{renderQueue:session.scheduler.summary()}:{})}:null});
        if(req.url==='/disconnect'||req.url==='/jobs'){
          const peer=session;
          if(!peer||peer.device.id!==data.device)return send({error:'SESSION_ENDED'},409);
          if(req.url==='/disconnect'){disconnect();return send({stopped:true});}
          if(data.op==='submit'&&data.type==='copy'){
            const src=await findSource(data.task?.source);
            validateCopy(data.task,peer.device,src?.device);
          }
          try{return send({result:peer.tasks.run(data)});}
          catch(e){return send({error:e.message},409);}
        }
        if(req.url==='/transfer'||req.url==='/tasks'){
          const peer=session;
          if(!peer?.render||data.device!==peer.device.id)return send({error:'SESSION_ENDED'},409);
          if(req.url==='/transfer'){
            if(!['sceneInfo','source','save','publish','discard','readFile'].includes(data.action?.op))return send({error:'Invalid transfer'},400);
            const cancel=new AbortController();
            res.once('close',()=>cancel.abort());
            try{return send(await peer.render.dispatch(data.action,cancel.signal));}
            catch(e){return send({error:e.message},409);}
          }
          if(!peer.scheduler)return send({error:'No Blender renderer'},409);
          if(data.op==='frames'){
            if(!Array.isArray(data.tasks)||!data.tasks.length||data.tasks.length>8)fail('Invalid frame count');
            const source=await findSource(data.tasks[0]?.source);
            for(const task of data.tasks)validateTask(task,source?.device);
          }
          if(data.op==='submit'){
            const source=await findSource(data.task?.source);
            validateTask(data.task,source?.device);
          }
          try{return send({result:peer.scheduler.request(data)});}
          catch(e){return send({error:e.message},409);}
        }
        if (req.url !== '/action' || !session || session.device.id !== data.device) return send({error:'Device unavailable'},409);
        if(desktop) validateDesktop(data.action,session.device.grants);
        else validateAction(data.action,session.device);
        if (job) return send({error:'Device busy'},409);
        const caller=new AbortController();
        res.once('close',()=>caller.abort());
        return send(await perform(data.action,caller.signal));
      }
      if (req.url === '/pair') {
        if (!code || session || Date.now() > pairingEnds || auth !== 'Bearer '+code) return send({error:'Invalid or expired code'},403);
        if (typeof data.name !== 'string' || !/^[\p{L}\p{N} _.-]{1,32}$/u.test(data.name) || !data.name.trim()) fail('Invalid name');
        const device = {id:'pc'+slot+'-'+randomUUID(), name:data.name.trim(),agentProtocol:1,batchProtocol:1};
        if(desktop) {
          validateGrants(data.grants);
          Object.assign(device,{type:'desktop',grants:data.grants});
          if(data.renderProtocol===1)device.renderProtocol=1;
          if(data.frameProtocol===1&&device.renderProtocol===1)device.frameProtocol=1;
          if(data.fileProtocol===1&&device.renderProtocol===1)device.fileProtocol=1;
          if(['1.0.0','1.1.0','1.2.0'].includes(data.clientVersion))device.clientVersion=data.clientVersion;
        } else if(ego) {
          if(data.scope!=='all'||data.engine!=='ego')fail('Expected a dedicated ego workspace');
          Object.assign(device,{type:'browser',engine:'ego',scope:'all',sites:[]});
        } else if(data.scope==='sites'||data.scope==='all') {
          const {scope,sites}=data;
          if(!Array.isArray(sites)||sites.length>20||(scope==='sites')!==!!sites.length||
            sites.some(site=>webUrl(site).origin!==site||site.length>300))fail('Invalid sites');
          Object.assign(device,{type:'browser',scope,sites});
        } else {
          const url = new URL(data.site);
          if (!['http:','https:'].includes(url.protocol) || url.origin !== data.site || data.site.length > 300) fail('Invalid site');
          device.site=url.origin;
        }
        code = null;
        session = {origin, key:token(), device, seen:Date.now()};
        if(device.renderProtocol===1){
          session.render=renderChannel(device.grants);
          if(capable(device))session.scheduler=scheduler({device,dispatch:session.render.dispatch,find:findSource,interval:renderInterval});
        }
        session.tasks=taskQueue({device,find:findSource,dispatch:session.render?.dispatch,action:queuedAction,
          validate:a=>desktop?validateDesktop(a,device.grants):validateAction(a,device)});
        device.taskQueue=session.tasks.summary();
        onPair?.();
        return send({key:session.key,device});
      }
      if (!session || session.origin !== origin || auth !== 'Bearer '+session.key) return send({error:'Session expired'},403);
      session.seen = Date.now();
      if(req.url==='/heartbeat')return send({alive:true});
      if(session.render&&req.url==='/render/poll'){
        const peer=session;
        if(data.wait===true){
          const cancel=new AbortController();
          res.once('close',()=>cancel.abort());
          await peer.render.waitForWork(cancel.signal);
          if(cancel.signal.aborted)return;
          if(peer!==session)return send({error:'Session expired'},403);
        }
        return send(peer.render.poll());
      }
      if(session.render&&req.url==='/render/result')return send(session.render.reply(data));
      if (req.url === '/stop') { disconnect(); return send({stopped:true}); }
      if (req.url === '/poll') {
        if (!job) return send({id:null});
        const first = !job.delivered;
        job.delivered = true;
        return send({id:job.id, remaining:job.deadline-Date.now(), ...(first ? {action:job.action} : {})});
      }
      if (req.url === '/result' && job?.delivered && job.id === data.id) {
        if(ego&&data.ok===false&&data.reason==='EGO_UNAVAILABLE'&&['open','navigate'].includes(job.action.op)){
          if(job.deadline-Date.now()>5000){
            job.navigation=job.action;
            job.action={kind:'browser',op:'tabs'};
            job.id=randomUUID();
            job.delivered=false;
          }else finish({error:navigationError(job.action)});
          return send({accepted:true});
        }
        if(job.navigation&&data.reason!=='ACCESS_REVOKED'){
          finish({error:navigationError(job.navigation,data.ok===true?data.result?.tabs:null)});
          return send({accepted:true});
        }
        if(ego&&data.ok===false&&data.reason==='OUT_OF_SCOPE'&&['open','navigate'].includes(job.action.op)){
          const url=new URL(job.action.url);
          if(url.hostname==='127.0.0.1'&&url.protocol==='http:'&&url.port){
            finish({error:'OUT_OF_SCOPE · 请在 Codex Devices 的浏览器共享中核对「网页权限」的本机端口 '+url.port+'。如已授权，请检查是否跳转到了未授权地址。'});
            return send({accepted:true});
          }
        }
        const reason=desktop ? (['DECLINED','AMBIGUOUS_CONTROL','PATH_CHANGED','STALE_CONTROL','APP_UNAVAILABLE','ACCESS_DENIED','NEED_BASE64'].includes(data.reason) ? data.reason : 'Action unavailable') : 'Action declined, expired or page changed. Request a fresh snapshot.';
        const browserError=!desktop && ['OUT_OF_SCOPE','TAB_UNAVAILABLE','REFRESH_SNAPSHOT','ACCESS_REVOKED','DECLINED','EGO_UNAVAILABLE'].includes(data.reason);
        finish(data.ok === true ? {device:session.device, result:data.result} : {error:browserError?data.reason:reason});
        return send({accepted:true});
      }
      send({error:'Invalid or expired request'},409);
    } catch { send({error:'Invalid input'},400); }
  });
  server.requestTimeout = desktop?30000:8000;
  server.headersTimeout = 8000;
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  await new Promise((resolve,reject) => {
    server.once('error', reject);
    server.listen(port,'127.0.0.1', resolve);
  });
  try {
    await fs.writeFile(file,JSON.stringify({port,control}),{mode:0o600,flag:'wx'});
  } catch (error) { server.close(); throw error; }
  timer = setInterval(expire,1000);
  return {port, code, async close() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    disconnect();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await fs.rm(file,{force:true});
  }};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if(process.argv[2]==='panel'||process.argv[2]==='worker'){
    const {createInterface}=await import('node:readline');
    const dir=process.env.CODEX_DEVICES_DIR||registry;
    const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
    const worker=process.argv[2]==='worker'?randomUUID():undefined;
    const stop=new AbortController();
    let inbox;
    // A one-shot panel caller may half-close stdin immediately after a request.
    // Only a foreground worker needs EOF to interrupt an idle receive.
    for(const event of worker?['end','error','close']:['error'])process.stdin.once(event,()=>stop.abort());
    process.stdout.once('error',()=>{stop.abort();lines.close();});
    try{
      for await(const line of lines){
        try{
          if(Buffer.byteLength(line)>(worker?200000:65536))throw Error();
          const args=JSON.parse(line);
          const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(16000)]);
          let result;
          if(!worker)result=await panelRequest(dir,args,signal);
          else if(!inbox){
            if(args.op!=='workerStart')throw Error();
            result=await conversation(dir,args,{worker,signal});
            inbox=result.id;
          }else{
            if(!['check','receive','reply'].includes(args.op)||args.wait>10)throw Error();
            result=await conversation(dir,args,{inbox,worker,signal});
          }
          console.log(JSON.stringify({result}));
        }catch(e){
          const message=['Device offline','Queue full','Output already queued','Invalid job','Publication in progress',
            'OUTPUT_EXISTS','Invalid agent settings','Agent access expired or revoked','Too many agents','Session unavailable or outdated',
            'Session unavailable or full','Insufficient render capacity','Batch unavailable',...channelErrors].includes(e.message)?e.message:'Invalid or expired request';
          if(!stop.signal.aborted)console.log(JSON.stringify({error:message}));
        }
      }
    }finally{if(inbox)await offline(dir,worker).catch(()=>{});}
  }else{
  const desktop=process.argv[3]==='desktop';
  const ego=process.argv[3]==='ego';
  const relay = await startRelay({slot:Number(process.argv[2]),desktop,ego,onEnd:()=>close(),
    onPair:process.argv[3]==='gui'?()=>console.log('PAIRED'):undefined});
  if(ego) console.log('EGO '+relay.code);
  else if(desktop) console.log('DESKTOP '+relay.code);
  else console.log('Device slot '+process.argv[2]+' | Pair within 5 minutes: '+relay.code);
  if(!desktop) console.log('Keep this window open. Press Enter to disconnect.');
  let closing = false;
  function close() {
    if (closing) return;
    closing = true;
    process.stdin.pause();
    void relay.close().then(()=>process.exit(0));
  }
  if(!desktop) {
    process.stdin.once('data',close);
    process.stdin.once('end',close);
    process.stdin.resume();
  }
  process.once('SIGINT',close);
  process.once('SIGTERM',close);
  }
}
