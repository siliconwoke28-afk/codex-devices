import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {frameNumber,jobId,scenePath,maxFile,chunk,validateRender} from './desktop/render-schema.mjs';

const check=(ok,msg='Invalid render request')=>{if(!ok)throw Error(msg);};
const terminal=new Set(['done','failed','cancelled']);
const renderer=device=>device.grants?.find(g=>g.kind==='blender');
export const capable=device=>device.type==='desktop'&&device.renderProtocol===1&&!!renderer(device);
export function validateTask(task,source){
  check(task&&typeof task==='object'&&Object.keys(task).every(k=>['source','folder','scene','output','frame'].includes(k)));
  check(source?.renderProtocol===1&&task.source===source.id&&source.type==='desktop','Source offline or requires an updated client');
  check(source.grants.some(g=>g.id===task.folder&&g.kind==='folder'&&g.write),'Choose a writable source folder for the scene and PNG');
  check(frameNumber(task.frame));
  scenePath(task.scene,'.blend');
  scenePath(task.output,'.png');
}
const safeErrors=new Set(['DECLINED','OUTPUT_EXISTS','CHECKSUM_MISMATCH','SCENE_CHANGED','PATH_CHANGED','ACCESS_DENIED',
  'RENDER_BUSY','RENDER_INVALID','BLENDER_FAILED','TRANSFER_FAILED','SESSION_ENDED','SOURCE_OFFLINE','RENDER_TIMEOUT']);
const hash=()=>createHash('sha256');
const validSize=n=>Number.isSafeInteger(n)&&n>0&&n<=maxFile;
const publicJob=({id,task,phase,progress,error,created,updated,worker,sha256,batch,batchSize,reused})=>
  ({id,worker,...task,phase,progress,error,created,updated,sha256,batch,batchSize,reused});

// The worker relay owns the queue. It lives beyond an individual MCP call or chat.
export function scheduler({device,dispatch,find,interval=1600}){
  const jobs=[];
  const waiting=[];
  let active,closed=false;
  const summary=()=>({pending:waiting.length+(active?1:0),capacity:8});
  function update(item,phase,progress=0){
    item.phase=phase;
    item.progress=progress;
    item.updated=Date.now();
  }
  async function execute(item){
    const {id,task,abort}=item;
    const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(7*3600000)]);
    const source=await find(task.source);
    check(source&&source.device.id===task.source,'SOURCE_OFFLINE');
    validateTask(task,source.device);
    const make=(op,payload,grant)=>({kind:'render',job:id,op,grant,...payload});
    const local=(op,payload={},sig=signal)=>dispatch(make(op,payload,renderer(device).id),sig);
    const remote=(op,payload={},sig=signal)=>source.send(make(op,payload,task.folder),sig);
    let opened=false,saving=false;
    try{
      update(item,'transferring');
      let offset=0,version,size;
      const input=hash();
      const group=item.sceneInfo;
      const reuse=group&&device.frameProtocol===1&&item.batch;
      const begin=async()=>{
        update(item,'awaiting_renderer');
        opened=true;
        return local('begin',{frame:task.frame,path:task.scene,size,client:source.device.name,...(reuse?{batch:item.batch}:{})});
      };
      if(reuse&&group.sha256){
        const info=await remote('sceneInfo',{path:task.scene,outputs:[task.output]});
        check(info.version===group.version&&info.size===group.size,'SCENE_CHANGED');
        size=info.size;
        const accepted=await begin();
        item.reused=accepted.reused===true;
      }
      while(!item.reused&&(!offset||offset<size)){
        signal.throwIfAborted();
        const part=await remote('source',{path:task.scene,offset,...(offset?{version}:{output:task.output})});
        if(!offset){
          size=part.size;
          version=part.version;
          check(validSize(size)&&typeof version==='string'&&/^[0-9a-f]{64}$/.test(version),'TRANSFER_FAILED');
          if(group)check(version===group.version&&size===group.size,'SCENE_CHANGED');
          if(!opened)await begin();
        }
        check(part.version===version&&part.size===size,'SCENE_CHANGED');
        const bytes=decode(part.data,size-offset);
        input.update(bytes);
        const ack=await local('upload',{offset,data:part.data});
        offset+=bytes.length;
        check(ack.next===offset,'TRANSFER_FAILED');
        update(item,'transferring',Math.floor(100*offset/size));
      }
      const sha256=item.reused?group.sha256:input.digest('hex');
      if(group){
        check(!group.sha256||group.sha256===sha256,'SCENE_CHANGED');
        group.sha256=sha256;
      }
      await local('run',{sha256});
      update(item,'rendering');
      let result;
      while(true){
        await delay(interval,undefined,{signal});
        result=await local('status');
        if(result.phase==='ready')break;
        check(result.phase==='rendering',['RENDER_TIMEOUT','CHECKSUM_MISMATCH'].includes(result.error)?result.error:'BLENDER_FAILED');
        if(Number.isFinite(result.progress))update(item,'rendering',Math.max(0,Math.min(99,result.progress)));
        if(Date.now()-item.checked>Math.max(100,interval*10)){
          check(await source.online(),'SOURCE_OFFLINE');
          item.checked=Date.now();
        }
      }
      check(validSize(result.size)&&/^[a-f0-9]{64}$/.test(result.sha256),'TRANSFER_FAILED');
      const output=hash();
      offset=0;
      update(item,'returning');
      while(offset<result.size){
        signal.throwIfAborted();
        const part=await local('download',{offset});
        const bytes=decode(part.data,result.size-offset);
        output.update(bytes);
        saving=true;
        if(!offset)update(item,'awaiting_output');
        const ack=await remote('save',{path:task.output,offset,size:result.size,sha256:result.sha256,data:part.data});
        offset+=bytes.length;
        check(ack.next===offset,'TRANSFER_FAILED');
        update(item,'returning',Math.floor(100*offset/result.size));
      }
      check(output.digest('hex')===result.sha256,'CHECKSUM_MISMATCH');
      signal.throwIfAborted();
      update(item,'publishing',100);
      check((await remote('publish')).saved===true,'TRANSFER_FAILED');
      saving=false;
      item.sha256=result.sha256;
    }finally{
      const cleanup=AbortSignal.timeout(30000);
      const retain=item.sha256&&item.sceneInfo&&device.frameProtocol===1&&waiting[0]?.batch===item.batch;
      await Promise.allSettled([
        opened&&local('dispose',retain?{retain:true}:{},cleanup),
        saving&&remote('discard',{},cleanup)
      ]);
    }
  }
  async function drain(){
    if(closed||active)return;
    const item=waiting.shift();
    if(!item)return;
    active=item;
    try{
      await execute(item);
      update(item,'done',100);
    }catch(e){
      if(item.abort.signal.aborted)update(item,'cancelled');
      else{
        item.error=safeErrors.has(e.message)?e.message:e.name==='TimeoutError'?'RENDER_TIMEOUT':'TRANSFER_FAILED';
        update(item,'failed');
      }
    }finally{
      active=null;
      void drain();
    }
  }
  function available(task){
    check(task&&task.source!==device.id,'Use a different machine for rendering');
    check(!jobs.some(j=>!terminal.has(j.phase)&&j.task.source===task.source&&j.task.folder===task.folder&&
      j.task.output===task.output),'Output already queued');
  }
  function request({op,task,tasks,id,owner,batch,batchSize,sceneInfo}){
    check(!closed&&capable(device));
    if(op==='list')return {jobs:jobs.filter(j=>!owner||j.owner===owner).map(publicJob),...summary()};
    if(op==='frames'){
      check(jobId(batch)&&Array.isArray(tasks)&&tasks.length>0&&tasks.length+summary().pending<=8,'Renderer queue is full');
      check(new Set(tasks.map(t=>t.output)).size===tasks.length,'Repeated output');
      tasks.forEach(available);
      if(sceneInfo){
        check(validSize(sceneInfo.size)&&typeof sceneInfo.version==='string'&&/^[0-9a-f]{64}$/.test(sceneInfo.version));
        sceneInfo={size:sceneInfo.size,version:sceneInfo.version};
      }
      // Preflight and enqueue in one event loop turn, with no per-frame registry scan.
      return {jobs:tasks.map(t=>request({op:'submit',task:t,owner,batch,batchSize,sceneInfo}))};
    }
    if(op==='submit'){
      check(summary().pending<8,'Renderer queue is full');
      available(task);
      const now=Date.now();
      const item={task,owner,batch,batchSize,sceneInfo,id:randomUUID(),worker:device.id,created:now,checked:now,updated:now,
        phase:'queued',progress:0,abort:new AbortController()};
      if(jobs.length>=64)jobs.splice(jobs.findIndex(j=>terminal.has(j.phase)),1);
      jobs.push(item);
      waiting.push(item);
      void drain();
      return publicJob(item);
    }
    const found=jobs.find(j=>jobId(id)&&j.id===id&&(!owner||j.owner===owner));
    check(found,'Unknown render job in this session');
    if(op==='cancel'&&!terminal.has(found.phase)){
      check(found.phase!=='publishing','Output is being committed. Check its status before retrying.');
      found.abort.abort();
      if(found===active)update(found,'cancelling');
      else{
        waiting.splice(waiting.indexOf(found),1);
        update(found,'cancelled');
      }
    }else check(['status','cancel'].includes(op));
    return publicJob(found);
  }
  return {request,summary,close(){closed=true;active?.abort.abort();waiting.length=0;}};
}
function decode(data,remaining){
  check(typeof data==='string'&&data.length<=Math.ceil(chunk/3)*4,'TRANSFER_FAILED');
  const b=Buffer.from(data,'base64');
  check(b.length===Math.min(remaining,chunk)&&b.toString('base64')===data,'TRANSFER_FAILED');
  return b;
}

// One bounded render channel per desktop, separate from interactive actions.
export function renderChannel(grants){
  const queue=[];
  let closed=false,wake;
  // Sleep while idle. A new job wakes the single authorized desktop immediately.
  function waitForWork(signal){
    if(queue.length||closed||signal.aborted||wake)return;
    return new Promise(resolve=>{
      const timer=setTimeout(done,5000);
      function done(){
        clearTimeout(timer);
        signal.removeEventListener('abort',done);
        wake=undefined;
        resolve();
      }
      wake=done;
      signal.addEventListener('abort',done,{once:true});
    });
  }
  function finish(item,value,error){
    const i=queue.indexOf(item);
    if(i<0)return;
    queue.splice(i,1);
    clearTimeout(item.timer);
    item.signal.removeEventListener('abort',item.cancel);
    if(error)item.reject(Error(error));
    else item.resolve(value);
  }
  function dispatch(action,signal){
    return new Promise((resolve,reject)=>{
      signal.throwIfAborted();
      check(!closed&&queue.length<24,'SESSION_ENDED');
      validateRender(action,grants);
      const item={id:randomUUID(),action,resolve,reject,signal,deadline:Date.now()+60000};
      item.cancel=()=>finish(item,null,'SESSION_ENDED');
      item.timer=setTimeout(()=>finish(item,null,'RENDER_TIMEOUT'),60000);
      signal.addEventListener('abort',item.cancel,{once:true});
      queue.push(item);
      wake?.();
    });
  }
  return {dispatch,waitForWork,poll(){
    const item=queue[0];
    if(!item)return {id:null};
    const first=!item.delivered;
    item.delivered=true;
    return {id:item.id,remaining:Math.max(1,item.deadline-Date.now()),...(first?{action:item.action}:{})};
  },reply(data){
    const item=queue[0];
    if(!item?.delivered||item.id!==data.id)return {accepted:false};
    finish(item,data.result,data.ok===true?null:safeErrors.has(data.reason)?data.reason:'TRANSFER_FAILED');
    return {accepted:true};
  },close(){
    closed=true;
    wake?.();
    for(const item of [...queue])finish(item,null,'SESSION_ENDED');
  }};
}
