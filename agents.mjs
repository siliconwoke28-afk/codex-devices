import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {jobId} from './desktop/render-schema.mjs';

const folder=dir=>path.join(dir,'agents');
const file=(dir,id)=>{
  if(!jobId(id))throw Error('Invalid agent ID');
  return path.join(folder(dir),id+'.json');
};
const validSessions=ids=>Array.isArray(ids)&&ids.length>=1&&ids.length<=16&&new Set(ids).size===ids.length&&
  ids.every(id=>typeof id==='string'&&/^pc(?:[1-9]|1[0-6])-/.test(id)&&jobId(id.slice(id.indexOf('-')+1)));
const validName=name=>typeof name==='string'&&/^[\p{L}\p{N} _.-]{1,32}$/u.test(name)&&name.trim().length>0;
const modes=['read','operate'];
const periods=[1,24,168];

export async function agentPolicy(dir,id){
  let record;
  try{record=JSON.parse(await fs.readFile(file(dir,id),'utf8'));}catch{/* Fail closed on missing or unreadable files. */}
  if(!record||record.id!==id||!validSessions(record.sessions)||!validName(record.name)||!modes.includes(record.mode)||
    !Number.isSafeInteger(record.expires)||record.expires<=Date.now())throw Error('Agent access expired or revoked');
  const {name,mode,sessions,expires}=record;
  return {id,name,mode,sessions,expires};
}

export async function agents(dir){
  let names;
  try{names=await fs.readdir(folder(dir));}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  const records=await Promise.all(names.filter(n=>n.endsWith('.json')&&jobId(n.slice(0,-5))).map(async n=>{
    try{return await agentPolicy(dir,n.slice(0,-5));}catch{return null;}
  }));
  return records.filter(Boolean).sort((a,b)=>a.expires-b.expires);
}

// Only the host's management connection can create or revoke a profile.
// Session UUIDs are never replaced by a slot number, device name or wildcard.
export async function createAgent(dir,{name,mode,sessions,hours},peers){
  if(!validName(name)||!modes.includes(mode)||!periods.includes(hours)||!validSessions(sessions))
    throw Error('Invalid agent settings');
  if(!sessions.every(id=>peers.some(p=>p.device.id===id&&p.device.agentProtocol===1)))
    throw Error('Session unavailable or outdated');
  if((await agents(dir)).length>=32)throw Error('Too many agents');
  const id=randomUUID();
  const record={id,name:name.trim(),mode,sessions,expires:Date.now()+hours*3600000};
  await fs.mkdir(folder(dir),{recursive:true,mode:0o700});
  await fs.writeFile(file(dir,id),JSON.stringify(record),{mode:0o600,flag:'wx'});
  return record;
}

export async function revokeAgent(dir,id){
  await fs.unlink(file(dir,id));
  return {revoked:true};
}

export function mcpEntry(id,readOnly=false){
  if(id!==undefined&&!jobId(id))throw Error('Invalid agent ID');
  return {command:process.execPath,args:[path.join(import.meta.dirname,'mcp.mjs'),
    ...(id===undefined?[]:['--agent',id]),...(readOnly?['--read-only']:[])]};
}
