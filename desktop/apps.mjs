import {execFile} from 'node:child_process';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {checkRoot} from './files.mjs';
import {validateDesktop} from './schema.mjs';

const win=process.platform==='win32';
export function nativeApp(request) {
  return new Promise((resolve,reject)=>{
    const cmd=win?path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'):'/usr/bin/osascript';
    const args=win?['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',path.join(import.meta.dirname,'windows.ps1')]:
      ['-l','JavaScript',path.join(import.meta.dirname,'mac.js')];
    const child=execFile(cmd,args,{encoding:'utf8',windowsHide:true,timeout:8500,maxBuffer:512*1024},(error,out,err)=>{
      if(error) return reject(Error(err.includes('STALE_CONTROL')?'STALE_CONTROL':'APP_UNAVAILABLE'));
      try {resolve(JSON.parse(out));} catch {reject(Error('APP_UNAVAILABLE'));}
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(request));
  });
}

export function describe(local,a) {
  validateDesktop(a,[local.grant]);
  if(!a.ref) return;
  const item=local.refs?.get(a.ref);
  if(!item || !item[a.op] || Date.now()>=item.expires) throw Error('STALE_CONTROL');
  return {role:item.role,label:item.label};
}
// Bind an exact unique label to the same short-lived control used by inspect.
// Inspection runs only after the local decision, followed by native identity checks.
export async function resolveNamed(local,a,run=nativeApp){
  validateDesktop(a,[local.grant]);
  if(!['pressNamed','setNamed'].includes(a.op))return a;
  const op=a.op==='pressNamed'?'press':'set';
  const {controls}=await appAction(local,{kind:'app',grant:a.grant,op:'inspect'},run);
  const matches=controls.filter(c=>c[op]&&c.label===a.label);
  if(matches.length!==1)throw Error('AMBIGUOUS_CONTROL');
  return {kind:'app',grant:a.grant,op,ref:matches[0].ref,...(op==='set'?{text:a.text}:{})};
}
export async function appAction(local,a,run=nativeApp) {
  a=await resolveNamed(local,a,run);
  describe(local,a);
  if(a.kind!=='app') throw Error('APP_UNAVAILABLE');
  checkRoot(local);
  const ref=local.refs?.get(a.ref);
  local.refs=new Map();
  const result=await run({path:local.root,op:a.op,text:a.text,target:ref?.target,control:ref?.key});
  if(a.op!=='inspect') return result;
  const controls=result.items.map(({key,label,role,press,set,value})=>{
    const item={label,role,press,set,value};
    if(press || set) {
      item.ref=randomBytes(32).toString('hex');
      local.refs.set(item.ref,{...item,key,target:result.target,expires:Date.now()+120000});
    }
    return item;
  });
  return {controls};
}
