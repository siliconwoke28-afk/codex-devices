import {request} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {readonly,validateDesktop,validateGrants} from './schema.mjs';
import {files} from './files.mjs';
import {renderClient} from './render.mjs';
import {validateRender} from './render-schema.mjs';
import {appAction,describe} from './apps.mjs';

export function post(port,route,data,key,signal,client='desktop') {
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path:route,method:'POST',signal,
      // SSH forwards TCP unchanged. Use the relay's accepted loopback authority
      // even when the local side of a native session chose an ephemeral port.
      headers:{host:'127.0.0.1:27861','content-type':'application/json','x-codex-device':client,authorization:'Bearer '+key}
    },res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('error',reject);
      res.on('data',s=>{body+=s;if(body.length>(route==='/render/poll'?2*1024*1024:262144)) res.destroy(Error('Invalid response'));});
      res.on('end',()=>{
        if(res.statusCode!==200) return reject(Object.assign(Error('共享端已断开或请求已过期。'),
          {network:res.statusCode===403&&(route==='/poll'||route.startsWith('/render/'))}));
        try {resolve(JSON.parse(body));} catch {reject(Error('Invalid response'));}
      });
    });
    const timer=setTimeout(()=>req.destroy(Object.assign(Error('设备网络连接超时。'),{network:true})),route.startsWith('/render/')?30000:10000);
    req.once('close',()=>clearTimeout(timer));
    req.on('error',reject);
    req.end(JSON.stringify(data));
  });
}

function reason(e) {
  if(['DECLINED','AMBIGUOUS_CONTROL','STALE_CONTROL','APP_UNAVAILABLE'].includes(e.message)) return e.message;
  if(e.message==='Use base64 for binary data') return 'NEED_BASE64';
  if(['EACCES','EPERM'].includes(e.code)) return 'ACCESS_DENIED';
  return 'PATH_CHANGED';
}

async function renderLoop({call,signal,locals,approve,launch,notify,interval}){
  const worker=renderClient({signal,launch,notify});
  let pending;
  try{
    while(!signal.aborted){
      const msg=await call('/render/poll',{wait:!pending});
      if(pending&&pending.id!==msg.id){pending.abort.abort();pending=null;}
      if(msg.action){
        const a=msg.action;
        const local=locals.find(l=>l.grant.id===a.grant);
        const job=pending={id:msg.id,abort:new AbortController()};
        const active=AbortSignal.any([signal,job.abort.signal,AbortSignal.timeout(Math.max(1,msg.remaining-300))]);
        job.work=(async()=>{
          validateRender(a,locals.map(l=>l.grant));
          if(a.op==='begin'||(['save','receive'].includes(a.op)&&!a.offset)){
            const action={kind:'render',op:a.op,path:a.path,text:a.op==='begin'?
              a.client+' · '+a.size+' bytes · frame '+a.frame:a.op==='receive'?a.client+' · '+a.size+' bytes':a.size+' bytes · PNG'};
            if(!await approve({action,path:local.root,remaining:msg.remaining},active))throw Error('DECLINED');
            active.throwIfAborted();
            const current=await call('/render/poll');
            if(current.id!==job.id||current.remaining<1000)throw Error('DECLINED');
          }
          active.throwIfAborted();
          const result=await worker.execute(local,a);
          job.reply={id:job.id,ok:true,result};
        })().catch(e=>{
          const failure=['OUTPUT_EXISTS','CHECKSUM_MISMATCH','RENDER_BUSY','SCENE_CHANGED','RENDER_INVALID'].includes(e.message)?e.message:reason(e);
          job.reply={id:job.id,ok:false,reason:failure};
        });
      }
      if(pending&&!pending.reply)await Promise.race([pending.work,delay(interval,undefined,{signal})]);
      if(pending?.reply){
        const reply=pending.reply;
        pending.abort.abort();
        pending=null;
        await call('/render/result',reply);
      }else if(!pending&&msg.id)await delay(interval,undefined,{signal});
    }
  }finally{
    pending?.abort.abort();
    await worker.close();
  }
}

// Poll during consent. Re-check the exact job immediately before executing it.
// Consent never survives cancellation, a dropped tunnel, or a new job ID.
export async function share({port,code,locals,name,signal,approve,log,interval=700,onReady,launch,notify}) {
  const grants=locals.map(x=>x.grant);
  validateGrants(grants);
  const canRender=grants.some(g=>['blender','folder'].includes(g.kind));
  const paired=await post(port,'/pair',{name,grants,clientVersion:'1.2.0',...(canRender?{renderProtocol:1,fileProtocol:1,frameProtocol:1}:{})},code,signal);
  const {key}=paired;
  const channel=new AbortController();
  signal=AbortSignal.any([signal,channel.signal]);
  const renders=paired.device.renderProtocol===1?renderLoop({signal,locals,approve,launch,notify,
    interval:Math.min(interval,400),call:(route,data={})=>post(port,route,data,key,signal)
  }).catch(error=>{channel.abort(error);}):null;
  const call=(route,data={})=>post(port,route,data,key,signal);
  if(onReady) onReady();
  else log('共享中。输入 q 回车撤销全部授权。');
  let pending;
  try {
    while(!signal.aborted) {
      const msg=await call('/poll');
      if(pending && pending.id!==msg.id) {
        pending.abort.abort();
        pending=null;
        log('上一条请求已取消。');
      }
      if(msg.action) {
        const a=msg.action;
        const local=locals.find(l=>l.grant.id===a.grant);
        const job={id:msg.id,abort:new AbortController(),local,a};
        pending=job;
        try {
          validateDesktop(a,grants);
          const control=a.label?{role:'按名称匹配唯一控件',label:a.label}:describe(local,a);
          log('请求 '+(local.grant.kind==='app'?'程序':'目录')+' '+local.root+' '+a.op+' '+(a.path||''));
          if(a.kind==='files' && readonly.includes(a.op)) job.yes=true;
          else approve({path:local.root,action:a,control,remaining:msg.remaining},job.abort.signal)
            .then(ok=>{job.yes=ok===true;},()=>{job.yes=false;});
        } catch(e) {job.error=reason(e);}
      }
      if(pending && (pending.error || pending.yes!==undefined)) {
        const {id,a,local,yes,error}=pending;
        const result={id,ok:false};
        if(error || !yes) result.reason=error || 'DECLINED';
        else {
          const start=Date.now(), now=await call('/poll');
          if(now.id!==id || now.remaining-(Date.now()-start)<(a.kind==='app'?10000:2000)) {
            pending.abort.abort();
            pending=null;
            if(now.id && now.id!==id) throw Error('请求已更换，重新连接后再试。');
            if(now.id) await call('/result',{id,ok:false,reason:'DECLINED'});
            continue;
          }
          signal.throwIfAborted();
          try {
            result.result=a.kind==='files'?files(local,a):await appAction(local,a);
            result.ok=true;
          } catch(e) {result.reason=reason(e);}
        }
        log(result.ok?'操作完成。':'未完成 '+result.reason);
        await call('/result',result);
        pending=null;
      }
      await delay(interval,undefined,{signal});
    }
    signal.throwIfAborted();
  } catch(e){
    if(channel.signal.aborted)throw channel.signal.reason;
    throw e;
  } finally {
    channel.abort();
    pending?.abort.abort();
    await renders;
    await post(port,'/stop',{},key,AbortSignal.timeout(1200)).catch(()=>{});
  }
}
