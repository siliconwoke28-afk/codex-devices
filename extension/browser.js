const broker='http://127.0.0.1:27862';
const fail=code=>{throw Error(code);};
const sensitive=/delete|remove|cancel|confirm|logout|sign.?out|unsubscribe|send|share|transfer|order|checkout|payment|purchase|submit|authorize|approve|reset|revoke|token|password|download|支付|购买|订单|下单|提交|删除|注销|退出|发送|确认|转账|授权|订阅|下载/i;
function risky(value){
  try{return sensitive.test(decodeURIComponent(value));}catch{return true;}
}
function web(value){
  const u=new URL(value);
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password||
    ['chromewebstore.google.com','chrome.google.com','microsoftedge.microsoft.com'].includes(u.hostname)||
    ['27861','27862'].includes(u.port))fail('OUT_OF_SCOPE');
  return u;
}
function local(u){
  return /^(localhost$|.*\.localhost$|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(u.hostname);
}
export function siteList(text){
  const sites=[...new Set(text.trim().split(/\s+/).filter(Boolean).map(value=>{
    const u=web(value.includes('://')?value:'https://'+value);
    if(u.pathname!=='/'||u.search||u.hash||u.origin.length>300)fail('OUT_OF_SCOPE');
    return u.origin;
  }))];
  if(!sites.length||sites.length>20)fail('OUT_OF_SCOPE');
  return sites;
}
function origins({scope,sites}){
  return scope==='all'?['http://*/*','https://*/*']:sites.map(site=>{
    const u=web(site);
    return u.protocol+'//'+u.hostname+'/*';
  });
}
export function permission(grant,request=false){
  return chrome.permissions[request?'request':'contains']({origins:origins(grant)});
}
async function send(route,data,code){
  const response=await fetch(broker+route,{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',
    headers:{'Content-Type':'application/json',...(code?{Authorization:'Bearer '+code}:{})},
    body:JSON.stringify(data),signal:AbortSignal.timeout(3500)});
  if(!response.ok)fail('PAIRING');
  return response.json();
}
export const challenge=()=>send('/challenge',{});
async function sign(secret,data){
  const encode=s=>new TextEncoder().encode(s);
  const key=await crypto.subtle.importKey('raw',encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes=await crypto.subtle.sign('HMAC',key,encode(data));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function remember(grant,nonce,code){
  const {secret}=await send('/remember',{...grant,nonce},code);
  await chrome.storage.local.set({link:{secret,grant}});
}
export async function resume({nonce,scope,saved}){
  const {link}=await chrome.storage.local.get('link');
  if(!saved||!link||link.grant.scope!==scope||!await permission(link.grant))return;
  const client=crypto.randomUUID();
  const proof=await sign(link.secret,'start:'+nonce+':'+scope+':'+client);
  const pair=await send('/resume',{nonce,scope,proof,client});
  if(pair.proof!==await sign(link.secret,'pair:'+nonce+':'+pair.code+':'+client))fail('PAIRING');
  return {grant:link.grant,code:pair.code};
}

export function browser(grant,onPage,live){
  const group=crypto.randomUUID();
  const refs=new Map();
  const authorized=value=>{
    try{
      const u=web(value);
      return grant.scope==='sites'?grant.sites.includes(u.origin):!local(u);
    }catch{return false;}
  };
  const valid=tab=>!tab.incognito&&authorized(tab.url)&&!tab.pendingUrl;
  const summary=t=>({tab:t.id,active:t.active,title:t.title?.slice(0,200),site:new URL(t.url).origin,status:t.status});
  const check=()=>{if(!live())fail('ACCESS_REVOKED');};
  async function read(id,wait){
    const get=()=>chrome.tabs.get(id).catch(()=>fail('TAB_UNAVAILABLE'));
    let tab=await get();
    for(let i=0;wait&&i<20&&(tab.pendingUrl||tab.status==='loading');i++){
      check();
      await new Promise(resolve=>setTimeout(resolve,150));
      tab=await get();
    }
    if(!valid(tab))fail('OUT_OF_SCOPE');
    const win=await chrome.windows.get(tab.windowId);
    if(win.type!=='normal'||win.incognito)fail('OUT_OF_SCOPE');
    check();
    return tab;
  }
  async function run(action,approved){
    const {op,tab:id,url}=action;
    if(!await permission(grant))fail('ACCESS_REVOKED');
    check();
    if(op==='tabs'){
      const tabs=await chrome.tabs.query({windowType:'normal'});
      return {tabs:tabs.filter(valid).map(summary)};
    }
    if(['open','navigate'].includes(op)&&!authorized(url))fail('OUT_OF_SCOPE');
    const tab=op==='open'?null:await read(id,op==='snapshot');
    const site=tab?new URL(tab.url).origin:'';
    if(approved&&(approved.url!==tab?.url||approved.id!==id))fail('REFRESH_SNAPSHOT');
    const review=(label,destination='')=>({review:{site,label,destination,id,url:tab?.url}});
    if(op==='open'||op==='navigate'){
      if(!approved&&risky(url))return review('打开网址',url);
      if(op==='navigate'){
        refs.delete(id);
        await chrome.tabs.update(id,{url});
        return {tab:id,requested:true};
      }
      const win=await chrome.windows.getLastFocused({windowTypes:['normal']});
      if(!win||win.incognito||win.type!=='normal')fail('TAB_UNAVAILABLE');
      check();
      const next=await chrome.tabs.create({url,windowId:win.id,active:true});
      return {tab:next.id,requested:true};
    }
    if(op==='focus'){
      await chrome.tabs.update(id,{active:true});
      check();
      await chrome.windows.update(tab.windowId,{focused:true});
      return {tab:id};
    }
    if(op==='reload'){
      refs.delete(id);
      await chrome.tabs.reload(id);
      return {tab:id,requested:true};
    }
    const inject=async(mode,documentId)=>{
      check();
      const [item]=await chrome.scripting.executeScript({
        target:{tabId:id,...(documentId?{documentIds:[documentId]}:{})},func:onPage,
        args:[mode,tab.url,{...action,kind:op},group,crypto.randomUUID()]
      }).catch(()=>fail(documentId?'REFRESH_SNAPSHOT':'TAB_UNAVAILABLE'));
      if(!item?.result||!item.documentId)fail('REFRESH_SNAPSHOT');
      return item;
    };
    if(op==='snapshot'||op==='scroll'){
      if(tab.status!=='complete')fail('TAB_UNAVAILABLE');
      refs.delete(id);
      const {documentId,result}=await inject(op);
      if(op==='snapshot')refs.set(id,{documentId,url:tab.url});
      return {tab:id,site,...result};
    }
    if(!['click','fill'].includes(op))fail('OUT_OF_SCOPE');
    const ref=refs.get(id);
    if(!ref||ref.url!==tab.url||tab.status!=='complete')fail('REFRESH_SNAPSHOT');
    const {result:info}=await inject('preview',ref.documentId);
    if(info.href&&!authorized(info.href))fail('OUT_OF_SCOPE');
    if(!approved&&(!info.simple||risky(info.href||'')||risky(info.label)||risky(info.context)))return review(info.label,info.destination);
    refs.delete(id);
    return (await inject('execute',ref.documentId)).result;
  }
  return {run,forget:id=>refs.delete(id)};
}
