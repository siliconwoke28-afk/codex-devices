import {parts} from './schema.mjs';

export const chunk=1024*1024;
export const maxFile=512*chunk;
export const jobId=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
export const frameNumber=n=>Number.isSafeInteger(n)&&n>=1&&n<=1048574;
export function scenePath(value,ext){
  const name=parts(value).at(-1);
  if(!name.toLowerCase().endsWith(ext)||name.length===ext.length)throw Error('Expected relative '+ext+' file');
  return value;
}
const check=ok=>{if(!ok)throw Error('Invalid render operation');};
const validSize=n=>Number.isSafeInteger(n)&&n>0&&n<=maxFile;
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export function validateRender(a,grants){
  check(a?.kind==='render'&&jobId(a.job));
  const g=grants.find(item=>item.id===a.grant);
  const folder=['sceneInfo','source','save','publish','discard','readFile','receive','commitFile'].includes(a.op);
  check(g&&g.kind===(folder?'folder':'blender'));
  if(folder&&!['sceneInfo','source','readFile'].includes(a.op))check(g.write);
  const keys=['kind','op','grant','job'];
  switch(a.op){
    case 'readFile':
      keys.push('path','offset','version');
      parts(a.path);
      check(a.offset===0?a.version===undefined:digest(a.version));
      break;
    case 'receive':
      keys.push('path','offset','size','data','client');
      parts(a.path);
      check(typeof a.client==='string'&&/^[\p{L}\p{N} _.-]{1,32}$/u.test(a.client));
      check(validSize(a.size)||a.size===0);
      check(typeof a.data==='string'&&a.data.length<=Math.ceil(chunk/3)*4);
      check(Buffer.from(a.data,'base64').toString('base64')===a.data&&
        Buffer.byteLength(a.data,'base64')===Math.min(chunk,a.size-a.offset)&&(a.size===0||a.size>a.offset));
      break;
    case 'commitFile':
      keys.push('sha256');
      check(digest(a.sha256));
      break;
    case 'sceneInfo':
      keys.push('path','outputs');
      scenePath(a.path,'.blend');
      check(Array.isArray(a.outputs)&&a.outputs.length>=1&&a.outputs.length<=64);
      a.outputs.forEach(p=>scenePath(p,'.png'));
      break;
    case 'source':
      keys.push('path','offset','version','output');
      if(a.output!==undefined)scenePath(a.output,'.png');
      scenePath(a.path,'.blend');
      check(a.offset===0?a.version===undefined:digest(a.version));
      break;
    case 'begin':
      keys.push('path','frame','size','client','batch');
      if(a.batch!==undefined)check(jobId(a.batch));
      scenePath(a.path,'.blend');
      check(frameNumber(a.frame)&&validSize(a.size)&&typeof a.client==='string'&&/^[\p{L}\p{N} _.-]{1,32}$/u.test(a.client));
      break;
    case 'save':
      keys.push('path','size','sha256');
      scenePath(a.path,'.png');
      check(validSize(a.size)&&digest(a.sha256));
      // fall through
    case 'upload':
      keys.push('data','offset');
      check(typeof a.data==='string'&&a.data.length<=Math.ceil(chunk/3)*4);
      check(Buffer.byteLength(a.data,'base64')<=chunk&&a.data.length>0&&Buffer.from(a.data,'base64').toString('base64')===a.data);
      break;
    case 'run':
      keys.push('sha256');
      check(digest(a.sha256));
      break;
    case 'download':keys.push('offset');break;
    case 'dispose':
      keys.push('retain');
      check(a.retain===undefined||a.retain===true);
      break;
    case 'publish':case 'status':break;
    case 'discard':break;
    default:check(false);
  }
  if(keys.includes('offset'))check(Number.isSafeInteger(a.offset)&&a.offset>=0&&a.offset<maxFile);
  check(Object.keys(a).every(k=>keys.includes(k)));
  return g;
}
