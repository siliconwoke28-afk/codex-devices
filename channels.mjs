import path from 'node:path';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {jobId} from './desktop/render-schema.mjs';

const assert=(ok,error='Invalid collaboration request')=>{if(!ok)throw Error(error);};
const validText=(s,n)=>typeof s==='string'&&s.isWellFormed()&&s.trim()!==''&&s.length<=n&&!/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(s);
const final=['done','failed','cancelled','expired'];
const minute=60000;
const unavailable='Channel unavailable';
const missing='Message unavailable';
const match=(obj,keys)=>assert(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k)));
export const channelErrors=[unavailable,missing,'Channel full','Duplicate request','Agent busy','Cannot continue','Invalid collaboration request'];
const routes=['trae','workbuddy','dsh'];
const schema=[
  'CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY, provider TEXT, name TEXT, mode TEXT, worker TEXT, expires INTEGER, seen INTEGER)',
  'CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, channel TEXT REFERENCES channels(id) ON DELETE CASCADE,'+
    ' requestId TEXT, replyTo TEXT, prompt TEXT, phase TEXT, created INTEGER, updated INTEGER, until INTEGER, progress TEXT, result TEXT, UNIQUE(channel,requestId))',
  'CREATE INDEX IF NOT EXISTS by_channel ON messages(channel, created)'
];
const summary='id,channel,replyTo,phase,created,updated,until';
const details=summary+',prompt,progress,result';
function transaction(db,fn){
  db.exec('BEGIN IMMEDIATE');
  try{
    const value=fn();
    db.exec('COMMIT');
    return value;
  }catch(error){
    db.exec('ROLLBACK');
    throw error;
  }
}
function expire(db,now){
  db.prepare('DELETE FROM channels WHERE expires<=?').run(now);
  db.prepare("UPDATE messages SET phase='expired',updated=? WHERE phase IN ('queued','running') AND until<=?").run(now,now);
  db.prepare("UPDATE messages SET phase='failed',result='AGENT_OFFLINE',updated=? WHERE phase IN ('queued','running') AND channel IN "+
    "(SELECT id FROM channels WHERE mode!='mcp' AND (worker IS NULL OR seen<?))").run(now,now-45000);
  db.prepare("UPDATE channels SET worker=NULL WHERE mode!='mcp' AND worker IS NOT NULL AND seen<?").run(now-45000);
}
function lookup(db,id){
  assert(jobId(id),unavailable);
  const c=db.prepare('SELECT * FROM channels WHERE id=?').get(id);
  assert(c,unavailable);
  return c;
}
function describe(c,now){
  const {id,provider,name,mode,expires,seen}=c;
  return {id,provider,name,mode,expires,seen,online:!!seen&&now-seen<45000&&(mode==='mcp'||!!c.worker)};
}
function create(db,args,worker,now){
  const {provider,name,hours}=args,mode=worker?provider==='workbuddy'?'openapi':'acp':'mcp';
  assert(routes.includes(provider)&&[1,24,168].includes(hours)&&typeof name==='string'&&/^[\p{L}\p{N} ._-]{1,48}$/u.test(name)&&name.trim());
  assert(db.prepare('SELECT count(*) n FROM channels').get().n<32,'Channel full');
  const id=randomUUID();
  db.prepare('INSERT INTO channels VALUES(?,?,?,?,?,?,?)').run(id,provider,name.trim(),mode,worker,now+hours*60*minute,worker?now:0);
  return describe(lookup(db,id),now);
}
function get(db,id,channel){
  assert(jobId(id),missing);
  const msg=db.prepare('SELECT '+details+' FROM messages WHERE id=?').get(id);
  assert(msg&&(!channel||msg.channel===channel),missing);
  return {...msg};
}
function submit(db,args,now){
  match(args,['channel','prompt','requestId','replyTo']);
  const {channel,prompt,replyTo=null,requestId=null}=args;
  const c=lookup(db,channel);
  assert(validText(prompt,8000)&&(requestId===null||typeof requestId==='string'&&/^[a-zA-Z0-9_.-]{1,80}$/.test(requestId)));
  if(requestId){
    const previous=db.prepare('SELECT * FROM messages WHERE channel=? AND requestId=?').get(channel,requestId);
    if(previous){
      assert(previous.replyTo===replyTo&&previous.prompt===prompt,'Duplicate request');
      return {id:previous.id,phase:previous.phase,channel,duplicate:true};
    }
  }
  assert(c.mode==='mcp'||c.worker,unavailable);
  if(replyTo!==null){
    const last=db.prepare('SELECT id,phase FROM messages WHERE channel=? ORDER BY rowid DESC LIMIT 1').get(channel);
    assert(c.mode==='acp'&&jobId(replyTo)&&last?.id===replyTo&&last.phase==='done','Cannot continue');
  }
  const {pending,total}=db.prepare("SELECT sum(phase IN ('queued','running')) pending,count(*) total FROM messages WHERE channel=?").get(channel);
  assert(pending<8&&total<100,'Channel full');
  const id=randomUUID(),until=Math.min(c.expires,now+30*minute);
  db.prepare("INSERT INTO messages(id,channel,requestId,replyTo,prompt,phase,created,updated,until) VALUES(?,?,?,?,?,'queued',?,?,?)")
    .run(id,channel,requestId,replyTo,prompt,now,now,until);
  return {id,channel,phase:'queued',until};
}
function claim(db,id,now){
  const busy=db.prepare("SELECT id,until FROM messages WHERE channel=? AND phase='running'").get(id);
  if(busy)return {busy:busy.id,until:busy.until};
  const job=db.prepare("SELECT id FROM messages WHERE channel=? AND phase='queued' ORDER BY rowid LIMIT 1").get(id);
  if(!job)return {empty:true};
  db.prepare("UPDATE messages SET phase='running',updated=? WHERE id=?").run(now,job.id);
  return {message:get(db,job.id,id)};
}
function receive(db,channel,args,worker,now){
  const c=lookup(db,channel);
  assert(worker?worker===c.worker:c.mode==='mcp',unavailable);
  if(!c.seen||now-c.seen>=4000)db.prepare('UPDATE channels SET seen=? WHERE id=?').run(now,channel);
  if(args.op==='receive'){
    match(args,['op','wait']);
    return claim(db,channel,now);
  }
  const {id,phase,text}=args;
  const msg=get(db,id,channel);
  assert(msg.phase!=='queued',missing);
  if(args.op==='check'){
    match(args,['op','id']);
    return {id,phase:msg.phase,until:msg.until};
  }
  match(args,['op','id','phase','text']);
  assert(args.op==='reply'&&['progress','done','failed'].includes(phase)&&validText(text,phase==='progress'?512:32000));
  if(msg.phase===phase&&msg.result===text)return {id,phase,duplicate:true};
  assert(msg.phase==='running',missing);
  if(phase==='progress')db.prepare('UPDATE messages SET progress=?,updated=? WHERE id=?').run(text,now,id);
  else db.prepare('UPDATE messages SET phase=?,result=?,updated=? WHERE id=?').run(phase,text,now,id);
  return {id,phase:phase==='progress'?'running':phase};
}
function control(db,args,worker,now){
  switch(args.op){
    case 'channels':{
      match(args,['op']);
      return {channels:db.prepare('SELECT * FROM channels ORDER BY rowid DESC').all().map(c=>describe(c,now)),
        messages:db.prepare('SELECT '+summary+' FROM messages ORDER BY rowid DESC LIMIT 100').all().map(m=>({...m}))};
    }
    case 'createInbox':case 'workerStart':{
      match(args,['op','provider','name','hours']);
      assert(args.op!=='workerStart'||jobId(worker));
      return create(db,args,args.op==='workerStart'?worker:null,now);
    }
    case 'inboxConfig':{
      match(args,['op','channel']);
      const c=lookup(db,args.channel);
      assert(c.mode==='mcp',unavailable);
      return {entry:{command:process.execPath,args:[path.join(import.meta.dirname,'mcp.mjs'),'--inbox',c.id]}};
    }
    case 'removeChannel':{
      match(args,['op','channel']);
      const c=lookup(db,args.channel);
      db.prepare('DELETE FROM channels WHERE id=?').run(c.id);
      return {removed:true};
    }
    case 'sendMessage':{
      const {op,...task}=args;
      return submit(db,task,now);
    }
    case 'messages':{
      match(args,['op','channel']);
      lookup(db,args.channel);
      return {messages:db.prepare('SELECT '+summary+' FROM messages WHERE channel=? ORDER BY rowid DESC').all(args.channel).map(m=>({...m}))};
    }
    case 'message':case 'cancelMessage':{
      match(args,args.op==='message'?['op','id','wait']:['op','id']);
      const msg=get(db,args.id);
      if(args.op==='message'||final.includes(msg.phase))return msg;
      db.prepare("UPDATE messages SET phase='cancelled',updated=? WHERE id=?").run(now,msg.id);
      return {...msg,phase:'cancelled',updated:now};
    }
    default:throw Error('Invalid collaboration request');
  }
}
export const channelOps=['channels','createInbox','inboxConfig','removeChannel','sendMessage','message','cancelMessage','messages'];
export async function conversation(dir,args,{worker,inbox,signal}={}){
  const {wait=0}=args;
  assert(Number.isSafeInteger(wait)&&wait>=0&&wait<=20);
  if(inbox!==undefined)assert(jobId(inbox),unavailable);
  if(worker!==undefined)assert(jobId(worker),unavailable);
  signal?.throwIfAborted();
  const {DatabaseSync}=await import('node:sqlite');
  const folder=path.join(dir,'collaboration');
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const file=path.join(folder,'inbox.db');
  const db=new DatabaseSync(file);
  try{
    if(process.platform!=='win32'&&(fs.statSync(file).mode&0o077))fs.chmodSync(file,0o600);
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON');
    for(const sql of schema)db.exec(sql);
    const end=Date.now()+wait*1000;
    let swept=0;
    while(true){
      signal?.throwIfAborted();
      const result=transaction(db,()=>{
        const now=Date.now();
        if(!swept||now-swept>=3000||args.op==='message'&&inbox===undefined&&now>=end){expire(db,now);swept=now;}
        if(inbox!==undefined){
          const c=lookup(db,inbox);
          assert(c.expires>now,unavailable);
          if(args.op==='verify'){
            match(args,['op']);
            assert(c.mode==='mcp'&&!worker,unavailable);
            return describe(c,now);
          }
          return receive(db,inbox,args,worker,now);
        }
        return control(db,args,worker,now);
      });
      const remaining=end-Date.now();
      if(remaining<=0||!(result.empty||args.op==='message'&&!final.includes(result.phase)))return result;
      await delay(Math.min(remaining,450),undefined,{signal});
    }
  }finally{db.close();}
}
export async function offline(dir,worker){
  if(!jobId(worker))return;
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(path.join(dir,'collaboration','inbox.db'));
  try{
    db.exec('PRAGMA busy_timeout=3000');
    transaction(db,()=>{
      db.prepare('UPDATE channels SET worker=NULL,seen=0 WHERE worker=?').run(worker);
      expire(db,Date.now());
    });
  }finally{db.close();}
}
