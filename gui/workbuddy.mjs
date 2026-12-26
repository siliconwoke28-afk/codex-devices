import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const base='https://www.workbuddy.cn/openapi/v2/localassistant';
const valid=value=>typeof value==='string'&&value.length>0&&value.length<=256;
async function payload(response){
  const reader=response.body?.getReader();
  if(!reader)throw Error('WB_PROTOCOL');
  const chunks=[];
  let total=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if((total+=value.byteLength)>1048576)throw Error('WB_PROTOCOL');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }finally{await reader.cancel().catch(()=>{});}
}

// The official local-assistant endpoint addresses an account, not a PC id.
// Require a unique reply envelope in addition to the incremental message cursor.
// Never forward arbitrary history, attachments or tool/permission events.
export function workBuddy({token,request=fetch,interval=3000}){
  if(typeof token!=='string'||!/^[a-zA-Z0-9._~+\/=-]{8,8192}$/.test(token))throw Error('WB_AUTH');
  const stop=new AbortController();
  async function api(path,signal,body){
    const method=body?'POST':'GET';
    const headers={Authorization:'Bearer '+token,Accept:'application/json'};
    if(body)headers['Content-Type']='application/json';
    let res,data;
    try{
      res=await request(base+path,{method,headers,redirect:'error',cache:'no-store',signal:AbortSignal.any([signal,stop.signal,AbortSignal.timeout(15000)]),
        ...(body?{body:JSON.stringify(body)}:{})});
      if(res.ok)data=await payload(res);
      else await res.body?.cancel().catch(()=>{});
    }catch{
      throw Error(signal.aborted||stop.signal.aborted?'CANCELLED':body?'WB_UNCERTAIN':'WB_NETWORK');
    }
    if([401,403].includes(res.status))throw Error('WB_AUTH');
    if(!res.ok||data?.code!==0||!data.data)throw Error(body?'WB_UNCERTAIN':'WB_PROTOCOL');
    return data.data;
  }
  async function ready(signal){
    if((await api('',signal)).online!==true)throw Error('WB_OFFLINE');
  }
  return {
    ready,stop(){stop.abort();token='';},
    async run({message,signal,progress=()=>{},check}){
      if(message.replyTo)throw Error('CANNOT_CONTINUE');
      await ready(signal);
      const marker='CD-'+randomUUID();
      const start='['+marker+']',end='[/'+marker+']';
      const content=message.prompt+'\n\n请把本任务的最终答复放在这两个独占一行的标记之间，标记外不要写其他内容。\n'+start+'\n…\n'+end;
      await check?.();
      signal.throwIfAborted();
      const {message_id:id}=await api('/message',signal,{msg_type:'text',content});
      if(!valid(id))throw Error('WB_UNCERTAIN');
      progress('已发送给 WorkBuddy 本地助理');
      const active=AbortSignal.any([signal,stop.signal]);
      let untagged=0;
      while(true){
        await delay(interval,undefined,{signal:active});
        const {messages}=await api('/message?message_id='+encodeURIComponent(id),signal);
        if(!Array.isArray(messages))throw Error('WB_PROTOCOL');
        let candidate;
        for(const m of messages){
          if(!m||m.message_id===id)continue;
          if(m.role==='user')throw Error('WB_CONCURRENT');
          if(m.role!=='assistant')continue;
          if(m.msg_type==='permission'||m.msg_type==='permission_request')progress('请在 WorkBuddy 中核对并确认操作');
          if(m.msg_type!=='text'||!Array.isArray(m.content)||!m.content.every(x=>typeof x==='string'))continue;
          const body=m.content.join('\n').trim();
          if(!body.startsWith(start)||!body.endsWith(end)){
            if(body&&++untagged>=10)throw Error('WB_UNMATCHED');
            continue;
          }
          const text=body.slice(start.length,-end.length).trim();
          if(!text||text==='…'||text.includes(marker)||candidate)throw Error('WB_UNMATCHED');
          if(text.length>32000)throw Error('REPLY_TOO_LARGE');
          candidate=text;
        }
        if(candidate)return candidate;
      }
    }
  };
}
