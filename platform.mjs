import {conversation,channelOps} from './channels.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {validateAction} from './actions.mjs';
import {agentPolicy,agents,createAgent,revokeAgent,mcpEntry} from './agents.mjs';
import {parts,validateDesktop} from './desktop/schema.mjs';
import {planFrames} from './desktop/frames.mjs';
import {chunk,maxFile,jobId} from './desktop/render-schema.mjs';
import {discover,request} from './peers.mjs';
import {validateTask,capable} from './scheduler.mjs';

const check=(ok,msg='Invalid job')=>{if(!ok)throw Error(msg);};
const only=(obj,fields)=>check(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>fields.includes(k)));
const terminal=new Set(['done','cancelled','failed']);
const errors=new Set(['OUTPUT_EXISTS','DECLINED','SCENE_CHANGED','SOURCE_OFFLINE','CHECKSUM_MISMATCH','SESSION_ENDED',
  'STALE_CONTROL','APP_UNAVAILABLE','AMBIGUOUS_CONTROL','ACCESS_DENIED','PATH_CHANGED','RENDER_INVALID','DEVICE_BUSY',
  'REFRESH_SNAPSHOT','OUT_OF_SCOPE','WAIT_TIMEOUT','FILE_TOO_LARGE','ACTION_FAILED','TRANSFER_FAILED','TIMEOUT']);
const safe=j=>({id:j.id,batch:j.batch,batchSize:j.batchSize,worker:j.worker,type:j.type,phase:j.phase,created:j.created,updated:j.updated,
  progress:j.progress,completed:j.completed,total:j.total,bytes:j.bytes,sha256:j.sha256,error:j.error});
const readable=(device,grant,write=false)=>device?.fileProtocol===1&&
  device.grants.some(g=>g.kind==='folder'&&g.id===grant&&(!write||g.write));

export function validateCopy(task,dest,src){
  only(task,['source','from','path','to','output']);
  check(src&&task.source===src.id&&src.id!==dest.id,'Choose another source device');
  check(readable(src,task.from)&&readable(dest,task.to,true),'Choose a shared folder and a writable destination on updated clients');
  parts(task.path);
  parts(task.output);
}

async function copyFile(j,find,dispatch,update){
  const {id:job,task,signal}=j;
  const origin=await find(task.source);
  check(origin&&origin.device.id===task.source,'SOURCE_OFFLINE');
  const send=(op,extra={},abort=signal)=>dispatch({kind:'render',grant:task.to,op,job,...extra},abort);
  let size,version,offset=0,started=false;
  const hash=createHash('sha256');
  try{
    do{
      signal.throwIfAborted();
      const part=await origin.send({kind:'render',op:'readFile',job,grant:task.from,path:task.path,offset,
        ...(offset?{version}:{})},signal);
      if(!offset){
        size=part.size;version=part.version;
        check(Number.isSafeInteger(size)&&size>=0&&size<=maxFile,'FILE_TOO_LARGE');
        check(typeof version==='string'&&/^[a-f0-9]{64}$/.test(version),'TRANSFER_FAILED');
        j.bytes=size;
      }
      check(part.size===size&&part.version===version,'SCENE_CHANGED');
      check(typeof part.data==='string'&&part.data.length<=Math.ceil(chunk/3)*4,'TRANSFER_FAILED');
      const bytes=Buffer.from(part.data,'base64');
      check(bytes.length===Math.min(chunk,size-offset)&&bytes.toString('base64')===part.data,'TRANSFER_FAILED');
      hash.update(bytes);
      started=true;
      if(!offset)update('awaiting_output');
      const ack=await send('receive',{size,offset,path:task.output,client:origin.device.name,data:part.data});
      offset+=bytes.length;
      check(ack.next===offset,'TRANSFER_FAILED');
      update('transferring',size?Math.floor(100*offset/size):100);
    }while(offset<size);
    signal.throwIfAborted();
    const sha256=hash.digest('hex');
    update('publishing',100);
    check((await send('commitFile',{sha256})).saved===true,'CHECKSUM_MISMATCH');
    started=false;
    j.sha256=sha256;
  }finally{
    if(started)await send('discard',{},AbortSignal.timeout(8000)).catch(()=>{});
  }
}

export function validateSteps(task,validate){
  only(task,['steps']);
  check(Array.isArray(task.steps)&&task.steps.length>0&&task.steps.length<=12);
  check(Buffer.byteLength(JSON.stringify(task))<=65536);
  for(const step of task.steps){
    check(step&&['files','app','browser','snapshot','click','fill'].includes(step.kind));
    validate(step);
  }
}

export function taskQueue({device,find,dispatch,action,validate}){
  const history=[],queue=[];
  let current,closed=false;
  const summary=()=>({pending:queue.length+Number(!!current),capacity:8});
  async function drain(){
    if(current||closed||!queue.length)return;
    const j=current=queue.shift();
    const update=(phase,progress=0)=>Object.assign(j,{phase,progress,updated:Date.now()});
    update('running');
    j.signal=AbortSignal.any([j.abort.signal,AbortSignal.timeout(3600000)]);
    try{
      if(j.type==='copy')await copyFile(j,find,dispatch,update);
      else{
        for(const step of j.task.steps){
          j.signal.throwIfAborted();
          const response=await action(step,j.signal);
          if(response.error)throw Error(response.error);
          j.completed++;
          update('running',Math.floor(100*j.completed/j.total));
          const result=response.result;
          if(Buffer.byteLength(JSON.stringify(result??{}))<=131072)j.result=result;
          else j.result={truncated:true};
        }
      }
      update('done',100);
    }catch(e){
      if(j.abort.signal.aborted)update('cancelled',j.progress);
      else{
        j.error=j.signal.aborted?'TIMEOUT':errors.has(e.message)?e.message:j.type==='copy'?'TRANSFER_FAILED':'ACTION_FAILED';
        update('failed',j.progress);
      }
    }finally{
      delete j.task;
      current=null;
      void drain();
    }
  }
  function run({op,id,type,task,owner,batch,batchSize}){
    check(!closed,'SESSION_ENDED');
    if(op==='list')return {jobs:history.filter(j=>!owner||j.owner===owner).map(safe),...summary()};
    if(op==='submit'){
      check(summary().pending<8,'Queue full');
      if(type==='workflow')validateSteps(task,validate);
      else{
        check(type==='copy'&&readable(device,task.to,true));
        check(!history.some(j=>j.type==='copy'&&!terminal.has(j.phase)&&j.task?.to===task.to&&
          j.task.output===task.output),'Output already queued');
      }
      const now=Date.now();
      const j={worker:device.id,owner,batch,batchSize,id:randomUUID(),type,task,phase:'queued',created:now,updated:now,progress:0,
        completed:type==='workflow'?0:undefined,total:task.steps?.length,abort:new AbortController()};
      if(history.length>=32)history.splice(history.findIndex(item=>terminal.has(item.phase)),1);
      history.push(j);queue.push(j);void drain();
      return safe(j);
    }
    const j=history.find(item=>item.id===id&&jobId(id)&&(!owner||item.owner===owner));
    check(j,'Unknown task for this session');
    if(op==='status')return {...safe(j),...(j.phase==='done'?{result:j.result}:{})};
    check(op==='cancel');
    if(!terminal.has(j.phase)){
      check(j.phase!=='publishing','Publication in progress');
      j.abort.abort();
      if(j===current)j.phase='cancelling';
      else{queue.splice(queue.indexOf(j),1);j.phase='cancelled';delete j.task;}
      j.updated=Date.now();
    }
    return safe(j);
  }
  return {run,summary,close(){closed=true;current?.abort.abort();queue.length=0;history.length=0;}};
}

export async function submitJob(peers,args,signal,{owner,batch,batchSize}={}){
  const {op,device,job,type,task}=args;
  const target=peers.find(p=>p.device.id===device);
  check(target?.device.taskQueue,'Choose an online device with an updated host');
  if(op==='submit'){
    only(args,['op','device','task','type']);
    if(type==='copy')validateCopy(task,target.device,peers.find(p=>p.device.id===task?.source)?.device);
  }else{
    check(['status','cancel','list'].includes(op));
    only(args,op==='list'?['op','device']:['op','device','job']);
    if(op!=='list')check(jobId(job));
  }
  const {result}=await request(target.entry,'/jobs',{op,device,id:job,type,task,owner,batch,batchSize},12000,signal);
  return {device,...(op==='list'?result:{job:result.id,result})};
}

const uncertain=(device,extra={})=>({device,...extra,error:'SUBMISSION_UNCONFIRMED',advice:'List jobs on this device before retrying.'});
function batchResult(batch,jobs){
  const accepted=jobs.filter(j=>j.job).length;
  return {batch,jobs,accepted,unconfirmed:jobs.length-accepted};
}

export async function dispatchJobs(peers,jobs,signal,owner){
  check(Array.isArray(jobs)&&jobs.length>=2&&jobs.length<=8&&new Set(jobs.map(j=>j?.device)).size===jobs.length,
    'Choose 2–8 distinct sessions');
  for(const spec of jobs){
    only(spec,['device','steps']);
    const device=peers.find(p=>p.device.id===spec.device)?.device;
    check(device?.taskQueue&&device.taskQueue.pending<device.taskQueue.capacity,'Session unavailable or full');
    validateSteps({steps:spec.steps},a=>device.type==='desktop'?validateDesktop(a,device.grants):validateAction(a,device));
  }
  // Preserve 1.0 workflow support for older hosts, without claiming batch tracking there.
  const tracking=jobs.every(j=>peers.find(p=>p.device.id===j.device).device.batchProtocol===1);
  const batch=tracking?randomUUID():undefined;
  const results=await Promise.allSettled(jobs.map(({device,steps})=>submitJob(peers,
    {op:'submit',device,type:'workflow',task:{steps}},signal,{owner,batch,batchSize:batch?jobs.length:undefined})));
  return batchResult(batch,results.map((r,i)=>r.status==='fulfilled'?r.value:uncertain(jobs[i].device)));
}

async function dispatchFrames(peers,args,signal,owner){
  only(args,['op','source','folder','scene','output','first','last','workers']);
  const {source,folder,scene}=args;
  const src=peers.find(p=>p.device.id===source)?.device;
  const plan=planFrames(peers.map(p=>p.device),args);
  const assignments=new Map();
  for(const {device,frame,output} of plan){
    const worker=peers.find(p=>p.device.id===device);
    check(capable(worker.device),'Invalid renderer');
    const task={source,folder,scene,frame,output};
    validateTask(task,src);
    if(!assignments.has(worker))assignments.set(worker,[]);
    assignments.get(worker).push(task);
  }
  const batch=randomUUID();
  let sceneInfo;
  if(src.frameProtocol===1){
    const origin=peers.find(p=>p.device.id===source);
    const info=await request(origin.entry,'/transfer',{device:source,action:{kind:'render',op:'sceneInfo',grant:folder,
      job:batch,path:scene,outputs:plan.map(p=>p.output)}},12000,signal);
    check(Number.isSafeInteger(info.size)&&info.size>0&&info.size<=maxFile&&
      typeof info.version==='string'&&/^[0-9a-f]{64}$/.test(info.version),'Invalid scene metadata');
    sceneInfo={version:info.version,size:info.size};
  }
  const replies=await Promise.all([...assignments].map(async ([worker,tasks])=>{
    const device=worker.device.id;
    try{
      const {result}=await request(worker.entry,'/tasks',{op:'frames',device,owner,batch,batchSize:plan.length,tasks,sceneInfo},12000,signal);
      check(result.jobs.length===tasks.length);
      return result.jobs.map(j=>({device,job:j.id,frame:j.frame,output:j.output}));
    }catch{return tasks.map(({frame,output})=>uncertain(device,{frame,output}));}
  }));
  return batchResult(batch,replies.flat().sort((a,b)=>a.frame-b.frame));
}

export async function overview(peers,signal,owner,batch){
  const jobs=[];
  await Promise.all(peers.flatMap(p=>['render','task'].map(async kind=>{
    const d=p.device;
    if(!(kind==='render'?d.renderQueue:d.taskQueue))return;
    try{
      const {result}=await request(p.entry,kind==='render'?'/tasks':'/jobs',{device:d.id,op:'list',owner},4000,signal);
      for(const j of result.jobs){
        if(batch&&j.batch!==batch)continue;
        jobs.push({kind,device:d.id,name:d.name,id:j.id,type:j.type||'render',
          phase:j.phase,progress:j.progress,created:j.created,updated:j.updated,error:j.error,
          batch:j.batch,batchSize:j.batchSize,frame:j.frame,reused:j.reused,completed:j.completed,total:j.total});
      }
    }catch{d.incomplete=true;}
  })));
  jobs.sort((a,b)=>Number(terminal.has(a.phase))-Number(terminal.has(b.phase))||b.updated-a.updated);
  // Every active job and all siblings of a visible batch stay together.
  const visible=new Set(jobs.filter((j,i)=>j.batch&&(i<96||!terminal.has(j.phase))).map(j=>j.batch));
  return {devices:peers.map(p=>p.device),jobs:jobs.filter((j,i)=>i<96||!terminal.has(j.phase)||visible.has(j.batch))};
}

export async function batchRequest(peers,args,signal,owner){
  if(args.op==='frames')return dispatchFrames(peers,args,signal,owner);
  only(args,['op','batch']);
  const {batch,op}=args;
  check(jobId(batch)&&['status','cancel'].includes(op));
  const {jobs,devices}=await overview(peers,signal,owner,batch);
  check(jobs.length,'Batch unavailable');
  if(op==='cancel')await Promise.all(jobs.map(async j=>{
    if(terminal.has(j.phase)||['publishing','cancelling'].includes(j.phase))return;
    const peer=peers.find(p=>p.device.id===j.device);
    try{
      const {result}=await request(peer.entry,j.kind==='render'?'/tasks':'/jobs',{device:j.device,op,id:j.id,owner},6000,signal);
      Object.assign(j,{phase:result.phase,updated:result.updated,progress:result.progress,error:result.error});
    }catch{j.unconfirmed=true;}
  }));
  const expected=jobs[0].batchSize;
  return {batch,jobs,expected,incomplete:jobs.length!==expected||devices.some(d=>d.incomplete)||jobs.some(j=>j.unconfirmed)};
}

// The control keys stay on the host. A desktop panel runs this code via its
// own authenticated SSH process, never through a paired browser or device key.
export async function panelRequest(dir,args,signal){
  const {op,device,job}=args;
  if(channelOps.includes(op))return conversation(dir,args,{signal});
  if(op==='agents')return {agents:await agents(dir)};
  if(op==='revokeAgent')return revokeAgent(dir,args.id);
  if(op==='agentConfig'){
    const agent=await agentPolicy(dir,args.id);
    return {entry:mcpEntry(agent.id),mode:agent.mode};
  }
  const peers=await discover(dir,signal);
  if(op==='overview')return {...await overview(peers,signal),management:1};
  if(op==='createAgent')return createAgent(dir,args,peers);
  if(op==='dispatch'){
    check(args.jobs?.every(j=>peers.find(p=>p.device.id===j.device)?.device.batchProtocol===1),'Session unavailable or outdated');
    return dispatchJobs(peers,args.jobs,signal);
  }
  if(op==='frames'||op==='cancelBatch')return batchRequest(peers,op==='frames'?args:{op:'cancel',batch:args.batch},signal);
  const peer=peers.find(p=>p.device.id===device);
  check(peer,'Device offline');
  if(op==='copy')return submitJob(peers,{device,op:'submit',type:'copy',task:args.task},signal);
  if(op==='render'){
    check(capable(peer.device));
    validateTask(args.task,peers.find(p=>p.device.id===args.task?.source)?.device);
    return request(peer.entry,'/tasks',{device,op:'submit',task:args.task},12000,signal);
  }
  if(op==='result'&&jobId(job)&&['render','task'].includes(args.kind))
    return request(peer.entry,args.kind==='render'?'/tasks':'/jobs',{device,op:'status',id:job},6000,signal);
  if(op==='cancel'&&jobId(job)&&['render','task'].includes(args.kind))
    return request(peer.entry,args.kind==='render'?'/tasks':'/jobs',{device,op,id:job},6000,signal);
  if(op==='disconnect')return request(peer.entry,'/disconnect',{device},6000,signal);
  throw Error('Invalid panel request');
}
