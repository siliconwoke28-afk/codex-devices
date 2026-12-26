import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {checkRoot,resolve} from './files.mjs';
import {chunk,maxFile,validateRender} from './render-schema.mjs';

const check=(ok,message='RENDER_INVALID')=>{if(!ok)throw Error(message);};
const png=Buffer.from('89504e470d0a1a0a','hex');
const hash=()=>createHash('sha256');
const version=s=>hash().update([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')).digest('hex');
function read(file,s,offset){
  check(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.size<=BigInt(maxFile)&&s.size>BigInt(offset));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    check(version(fs.fstatSync(fd,{bigint:true}))===version(s));
    const bytes=Buffer.alloc(Math.min(chunk,Number(s.size)-offset));
    check(fs.readSync(fd,bytes,0,bytes.length,offset)===bytes.length);
    check(version(fs.fstatSync(fd,{bigint:true}))===version(s));
    return bytes.toString('base64');
  }finally{fs.closeSync(fd);}
}
function source(local,a){
  if(a.op==='sceneInfo'){
    for(const output of a.outputs)check(!resolve(local,output,true).stat,'OUTPUT_EXISTS');
    const {stat}=resolve(local,a.path);
    check(stat.isFile()&&stat.nlink===1n&&stat.size>0n&&stat.size<=BigInt(maxFile));
    return {size:Number(stat.size),version:version(stat)};
  }
  if(a.output)check(!resolve(local,a.output,true).stat,'OUTPUT_EXISTS');
  const {file,stat}=resolve(local,a.path);
  check(!a.offset||a.version===version(stat),'SCENE_CHANGED');
  if(a.op==='readFile'&&stat.isFile()&&stat.size===0n&&!a.offset)return {size:0,version:version(stat),data:''};
  return {size:Number(stat.size),version:version(stat),data:read(file,stat,a.offset)};
}
function append(item,a){
  const bytes=Buffer.from(a.data,'base64');
  check(item.offset===a.offset&&item.offset+bytes.length<=item.size&&item.fd!==undefined);
  if(item.output&&a.offset===0)check(bytes.subarray(0,png.length).equals(png));
  fs.writeFileSync(item.fd,bytes);
  item.offset+=bytes.length;
  item.hash.update(bytes);
  return {next:item.offset};
}
function seal(item,expected){
  check(item.offset===item.size&&item.fd!==undefined);
  fs.fsyncSync(item.fd);
  fs.closeSync(item.fd);
  item.fd=undefined;
  check(item.hash.digest('hex')===expected,'CHECKSUM_MISMATCH');
}
function closeFile(item){
  if(item.fd!==undefined){fs.closeSync(item.fd);item.fd=undefined;}
}
export function blenderArgs(scene,output,frame){
  return ['--background','--factory-startup','--disable-autoexec','--offline-mode',scene,
    '--render-output',output,'--render-format','PNG','--use-extension','1','--render-frame',String(frame)];
}

// Only a locally selected Blender installation receives these fixed arguments.
export function launchBlender(exe,dir,frame,signal,progress){
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,blenderArgs(path.join(dir,'input.blend'),path.join(dir,'image-######'),frame),
      {cwd:dir,windowsHide:true,shell:false,stdio:['ignore','pipe','ignore']});
    const cancel=()=>child.kill('SIGKILL');
    signal.addEventListener('abort',cancel,{once:true});
    if(signal.aborted)cancel();
    child.stdout.on('data',data=>{
      const samples=[...data.toString().matchAll(/Sample\s+(\d+)\s*\/\s*(\d+)/gi)].at(-1);
      if(samples&&Number(samples[2]))progress(Math.min(99,Math.floor(100*Number(samples[1])/Number(samples[2]))));
    });
    child.once('error',reject);
    child.once('close',code=>{
      signal.removeEventListener('abort',cancel);
      if(code!==0||signal.aborted)return reject(Error('BLENDER_FAILED'));
      resolve();
    });
  });
}

export function renderClient({signal,launch=launchBlender,notify=()=>{},timeout=6*3600000}){
  let worker,cached;
  async function clearScene(){
    const old=cached;
    if(!old)return;
    cached=undefined;
    clearTimeout(old.timer);
    await fs.promises.rm(old.dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  }
  const saves=new Map();
  function discard(item){
    if(!item)return;
    clearTimeout(item.timer);
    saves.delete(item.job);
    closeFile(item);
    try{
      const {file:parent}=resolve(item.local,path.posix.dirname(item.path));
      if(parent!==path.dirname(item.temp))return;
      const s=fs.lstatSync(item.temp,{bigint:true});
      if(s.dev===item.dev&&s.ino===item.ino)fs.unlinkSync(item.temp);
    }catch{}
  }
  function scheduleDiscard(item){
    clearTimeout(item.timer);
    item.timer=setTimeout(()=>discard(item),120000);
    item.timer.unref();
  }
  async function dispose(item,retain=false){
    if(!item)return;
    item.abort.abort();
    closeFile(item);
    await item.work;
    // Keep only the verified input between adjacent frames of this batch.
    // Never reuse an output directory or retain a project across shares.
    if(retain&&item.batch&&item.phase==='ready'&&!signal.aborted){
      await clearScene();
      let dir;
      try{
        dir=fs.mkdtempSync(path.join(os.tmpdir(),'devices-scene-'));
        fs.renameSync(path.join(item.dir,'input.blend'),path.join(dir,'input.blend'));
        cached={dir,batch:item.batch,grant:item.grant,size:item.size,timer:setTimeout(()=>void clearScene(),120000).unref()};
      }catch{if(dir)await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{});}
    }
    await fs.promises.rm(item.dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
    if(worker===item){worker=undefined;notify(null);}
  }
  async function begin(local,a){
    check(!worker,'RENDER_BUSY');
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'devices-blender-'));
    const item={job:a.job,grant:a.grant,batch:a.batch,dir,size:a.size,frame:a.frame,offset:0,hash:hash(),phase:'uploading',progress:0,
      abort:new AbortController()};
    try{
      if(cached&&cached.batch===a.batch&&cached.grant===a.grant&&cached.size===a.size){
        const file=path.join(cached.dir,'input.blend');
        const stat=fs.lstatSync(file,{bigint:true});
        check(stat.isFile()&&stat.nlink===1n&&stat.size===BigInt(a.size));
        fs.renameSync(file,path.join(dir,'input.blend'));
        item.reused=true;
      }else item.fd=fs.openSync(path.join(dir,'input.blend'),'wx',0o600);
    }catch(e){fs.rmdirSync(dir);throw e;}
    finally{void clearScene();}
    worker=item;
    item.report=()=>notify({job:a.job,scene:path.basename(a.path),frame:a.frame,client:a.client,phase:item.phase,progress:item.progress});
    item.report();
    return {ready:true,...(item.reused?{reused:true}:{})};
  }
  function start(item,local,a){
    check(item.phase==='uploading');
    if(!item.reused)seal(item,a.sha256);
    const exe=process.platform==='darwin'?path.join(local.root,'Contents','MacOS','Blender'):local.root;
    const active=AbortSignal.any([signal,item.abort.signal,AbortSignal.timeout(timeout)]);
    item.phase='rendering';
    item.report();
    item.work=(async()=>{
      try{
        if(item.reused){
          const input=hash();
          for await(const bytes of fs.createReadStream(path.join(item.dir,'input.blend'),{signal:active}))input.update(bytes);
          check(input.digest('hex')===a.sha256,'CHECKSUM_MISMATCH');
        }
        await launch(exe,item.dir,item.frame,active,value=>{item.progress=value;item.report();});
        active.throwIfAborted();
        const file=path.join(item.dir,'image-'+String(item.frame).padStart(6,'0')+'.png');
        const stat=fs.lstatSync(file,{bigint:true});
        check(stat.isFile()&&stat.nlink===1n&&stat.size>8n&&stat.size<=BigInt(maxFile));
        const digest=hash();
        for await(const bytes of fs.createReadStream(file,{signal:active}))digest.update(bytes);
        item.result={size:Number(stat.size),sha256:digest.digest('hex')};
        item.file=file;
        item.stat=stat;
        item.phase='ready';
        item.progress=100;
      }catch(e){item.phase='failed';item.error=active.reason?.name==='TimeoutError'?'RENDER_TIMEOUT':
        e.message==='CHECKSUM_MISMATCH'?e.message:'BLENDER_FAILED';}
      item.report();
    })();
    return {started:true};
  }
  function save(local,a){
    const {file,stat}=resolve(local,a.path,true);
    check(!stat,'OUTPUT_EXISTS');
    if(!a.offset){
      check(!saves.has(a.job)&&saves.size<8);
      const temp=path.join(path.dirname(file),'.device-render-'+randomUUID());
      const fd=fs.openSync(temp,'wx',0o600);
      const {dev,ino}=fs.fstatSync(fd,{bigint:true});
      saves.set(a.job,{grant:a.grant,local,temp,fd,dev,ino,job:a.job,path:a.path,output:a.op==='save',size:a.size,sha256:a.sha256,offset:0,hash:hash()});
    }
    const item=saves.get(a.job);
    check(item?.grant===a.grant&&item.output===(a.op==='save')&&item.path===a.path&&item.size===a.size&&item.sha256===a.sha256);
    scheduleDiscard(item);
    return append(item,a);
  }
  async function execute(local,a){
    signal.throwIfAborted();
    validateRender(a,[local.grant]);
    if(['discard','publish','commitFile'].includes(a.op)){
      const item=saves.get(a.job);
      check(item?.grant===a.grant);
      if(a.op==='discard'){discard(item);return {removed:true};}
      check(item.output===(a.op==='publish'));
      if(!item.output)item.sha256=a.sha256;
      clearTimeout(item.timer);
      try{
        seal(item,item.sha256);
        const {file,stat}=resolve(local,item.path,true);
        check(!stat,'OUTPUT_EXISTS');
        check(path.dirname(file)===path.dirname(item.temp));
        const current=fs.lstatSync(item.temp,{bigint:true});
        check(current.dev===item.dev&&current.ino===item.ino&&current.isFile()&&current.nlink===1n&&current.size===BigInt(item.size));
        const digest=hash();
        for await(const bytes of fs.createReadStream(item.temp,{signal}))digest.update(bytes);
        check(digest.digest('hex')===item.sha256,'CHECKSUM_MISMATCH');
        signal.throwIfAborted();
        check(!resolve(local,item.path,true).stat&&version(fs.lstatSync(item.temp,{bigint:true}))===version(current));
        fs.linkSync(item.temp,file);
        return {saved:true};
      }finally{discard(item);}
    }
    if(['source','sceneInfo','readFile'].includes(a.op))return source(local,a);
    if(a.op==='save'||a.op==='receive')return save(local,a);
    if(a.op==='dispose'&&worker?.job===a.job&&worker.grant===a.grant){
      await dispose(worker,a.retain);
      return {removed:true};
    }
    checkRoot(local);
    if(a.op==='begin')return begin(local,a);
    const item=worker;
    check(item?.job===a.job&&item.grant===a.grant);
    if(a.op==='status')return {phase:item.phase,progress:item.progress,error:item.error,...item.result};
    if(a.op==='upload')return append(item,a);
    if(a.op==='run')return start(item,local,a);
    check(a.op==='download'&&item.phase==='ready');
    return {data:read(item.file,item.stat,a.offset)};
  }
  const stop=()=>{worker?.abort.abort();};
  signal.addEventListener('abort',stop,{once:true});
  return {execute,async close(){
    signal.removeEventListener('abort',stop);
    for(const item of saves.values())discard(item);
    await dispose(worker);
    await clearScene();
  }};
}
