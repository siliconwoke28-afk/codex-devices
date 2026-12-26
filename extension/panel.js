import {challenge,remember,resume,permission,siteList,browser} from './browser.js';
const params=new URL(location.href).searchParams;
const multi=params.has('multi');
let invitation,remote;
const $ = id => document.getElementById(id);
const tabId = Number(new URL(location.href).searchParams.get('tab'));
let target, pageUrl, key, closed=false, pending, deadline, nextPoll, lastSeen;
const base='http://127.0.0.1:27861';

// Runs in the extension's isolated world. There is no remote script, URL or selector input.
function onPage(op, expectedUrl, action, group, version) {
  if (!['http:','https:'].includes(location.protocol) || (expectedUrl && location.href !== expectedUrl)) throw Error('Page changed');
  if (op === 'identify') return {url:location.href,site:location.origin};
  if(op==='scroll'){
    window.scrollBy({top:action.dy,behavior:'instant'});
    return {y:window.scrollY,height:document.documentElement.scrollHeight};
  }
  const cache = '__codexDevices_'+group;
  const visible = n => n.isConnected && n.getClientRects().length && getComputedStyle(n).visibility==='visible'
    && !n.closest('[hidden],[inert],[aria-hidden="true"]') && !n.disabled;
  function field(n) {
    return (n instanceof HTMLSelectElement&&!n.multiple || n instanceof HTMLTextAreaElement || n instanceof HTMLInputElement && ['text','search','date'].includes(n.type))
      && !n.readOnly && !/password|passcode|cc-|one-time-code|otp|密码|验证码/i.test([n.autocomplete,n.name,n.id,n.placeholder,n.ariaLabel].join(' '));
  }
  function describe(n) {
    const label=(n.getAttribute('aria-label') || n.innerText || n.getAttribute('placeholder') || n.labels?.[0]?.innerText || n.title || '').trim();
    const select=n instanceof HTMLSelectElement;
    const options=select?Array.from(n.options).filter(o=>!o.matches(':disabled')&&!o.hidden).slice(0,20).map(o=>o.label.slice(0,80)):undefined;
    const checked=n instanceof HTMLInputElement&&['checkbox','radio'].includes(n.type)?n.checked:undefined;
    return {tag:n.localName,label:label.slice(0,160),kind:field(n)?'fill':'click',type:n.type,options,checked};
  }
  const signature=n=>JSON.stringify([describe(n),n.href,n.target,n.download,n.hasAttribute('download'),n.getAttribute('onclick'),
    n instanceof HTMLSelectElement?Array.from(n.options).map(o=>[o.label,o.value,o.selected,o.disabled,o.hidden]):null,
    n.getAttribute('role'),n.type,n.name,n.form?.action,n.getAttribute('formaction'),n.innerText?.slice(0,2048)]);
  if (op === 'snapshot') {
    const refs=new Map();
    const elements=[];
    for (const n of document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"]')) {
      if (!visible(n) || n.matches('input:not([type=checkbox]):not([type=radio]),textarea,select') && !field(n)) continue;
      if (!field(n) && !describe(n).label) continue;
      const ref=version+':'+refs.size;
      refs.set(ref,{n,check:signature(n)});
      elements.push({ref,...describe(n)});
      if (refs.size===100) break;
    }
    globalThis[cache]=refs;
    return {title:document.title.slice(0,200),text:(document.body?.innerText || '').slice(0,12000),elements};
  }
  const record=globalThis[cache]?.get(action.ref);
  if (!record || !visible(record.n) || signature(record.n)!==record.check) throw Error('Stale element');
  const n=record.n;
  const info=describe(n);
  if (action.kind!==info.kind || !['click','fill'].includes(action.kind)) throw Error('Not allowed');
  if (n instanceof HTMLAnchorElement && !['http:','https:'].includes(n.protocol)) throw Error('Unsupported link');
  if(op==='preview'){
    const link=n instanceof HTMLAnchorElement;
    const search=n instanceof HTMLInputElement && (n.type==='search'||/^(search|搜索|搜尋)$/i.test(info.label));
    const simple=search||link&&!n.hasAttribute('download')&&!n.hasAttribute('onclick')&&!n.closest('form')&&!n.getAttribute('role');
    return {label:info.label || info.tag,destination:link?n.origin:'',href:link?n.href:'',simple,
      context:[n.getAttribute('aria-label'),n.innerText,n.getAttribute('formaction'),n.form?.action].join(' ').slice(0,2048)};
  }
  if (op!=='execute') throw Error('Unknown command');
  delete globalThis[cache];
  if (action.kind==='click') n.click();
  else {
    if(n instanceof HTMLSelectElement){
      const options=Array.from(n.options).filter(o=>!o.matches(':disabled')&&!o.hidden&&!o.closest('[hidden]')&&o.label===action.text);
      if(options.length!==1)throw Error('Expected a unique option');
      n.selectedIndex=options[0].index;
    }else{
      if(n.type==='date'){
        const test=document.createElement('input');
        test.type='date';test.value=action.text;
        if(!test.value||test.value!==action.text)throw Error('Expected a date');
      }
      const proto=n instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(n,action.text);
    }
    n.dispatchEvent(new Event('input',{bubbles:true}));
    n.dispatchEvent(new Event('change',{bubbles:true}));
  }
  return {applied:true};
}

const group=crypto.randomUUID();
async function page(op,action) {
  const [item]=await chrome.scripting.executeScript({
    target:target || {tabId},func:onPage,args:[op,pageUrl || null,action || null,group,crypto.randomUUID()]
  });
  if (!item?.result || !item.documentId) throw Error('页面不可用');
  if (!target) target={tabId,documentIds:[item.documentId]};
  return item.result;
}
async function post(route,data,secret=key) {
  const response=await fetch(base+route,{
    method:'POST',cache:'no-store',credentials:'omit',redirect:'error',
    signal:AbortSignal.timeout(route==='/stop'?3500:5500),keepalive:route==='/stop',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
    body:JSON.stringify(data)
  });
  if (!response.ok) throw Error('操作已过期或连接失效');
  return response.json();
}
function clearReview() {
  pending=null;
  $('review').hidden=true;
  $('details').textContent='';
}
function stop(reason) {
  if (closed) return;
  closed=true;
  clearTimeout(nextPoll);
  clearReview();
  if (key) void post('/stop',{}).catch(()=>{});
  key=null;
  $('session').hidden=$('pair').hidden=true;
  $('status').textContent='已停止';
  $('status').className='';
  $('message').textContent=reason;
}
function disconnected() {stop('连接已断开。请在应用中重新开始共享。');}
async function report(id,ok,result,reason) {
  if (closed) return;
  await post('/result',{id,ok,result,reason});
}
async function handle(id,action,remaining) {
  try {
    if(remote){
      if(action.kind!=='browser')throw Error();
      const output=await remote.run(action);
      if(!output.review)return await report(id,true,output);
      if(closed)return;
      const {site,label,destination}=output.review;
      pending={id,action,approval:output.review};
      deadline=performance.now()+remaining-500;
      $('kind').textContent=action.op==='fill'?'请求填写':action.op==='click'?'请求点击':'请求打开网址';
      $('details').textContent=[site,label,destination,action.text&&'内容  '+JSON.stringify(action.text)].filter(Boolean).join('\n');
      $('review').hidden=false;
      $('reject').focus();
      const win=await chrome.windows.getCurrent();
      await chrome.windows.update(win.id,{focused:true});
      return;
    }
    if (action.kind==='snapshot') {
      const snapshot=await page('snapshot');
      await report(id,true,snapshot);
      return;
    }
    if (!['click','fill'].includes(action.kind)) throw Error();
    const info=await page('preview',action);
    if (closed) return;
    pending={id,action};
    deadline=performance.now()+remaining-500;
    $('kind').textContent=action.kind==='click'?'请求点击':'请求填写';
    $('details').textContent='控件  '+JSON.stringify(info.label)+(info.destination?'\n目标  '+info.destination:'')
      +(action.kind==='fill'?'\n内容  '+JSON.stringify(action.text):'');
    $('review').hidden=false;
    $('reject').focus();
  }catch(e){
    await report(id,false,undefined,e.message);
    if(e.message==='ACCESS_REVOKED')stop('网站权限已被收回。');
  }
}
async function poll(retry=0) {
  if (closed) return;
  try {
    let data;
    try{data=await post('/poll',{});}
    catch(error){
      // Retry a dropped heartbeat only. An operation or result must never be replayed.
      if(closed||retry>=2||!['TimeoutError','TypeError'].includes(error.name))throw error;
      $('status').textContent='正在重连';
      nextPoll=setTimeout(()=>poll(retry+1),500*(retry+1));
      return;
    }
    if (closed) return;
    if(retry)$('status').textContent='共享中';
    lastSeen=performance.now();
    if (pending && pending.id!==data.id) clearReview();
    if (data.action) {
      // Page inspection or navigation may last longer than the heartbeat
      // interval. A heartbeat never polls for or replays another action.
      const beat=setInterval(()=>{if(!closed)void post('/heartbeat',{}).catch(()=>{});},5000);
      try{await handle(data.id,data.action,data.remaining);}
      finally{clearInterval(beat);}
    }
    if (pending) {
      const seconds=Math.ceil((deadline-performance.now())/1000);
      $('time').textContent=Math.max(0,seconds)+' 秒后失效';
      if (seconds<=0) clearReview();
    }
    if (!closed) nextPoll=setTimeout(poll,750);
  } catch { disconnected(); }
}
async function decide(yes) {
  if (!pending || closed) return;
  const {id,action,approval}=pending;
  clearReview();
  try {
    if (!yes || performance.now()>=deadline || performance.now()-lastSeen>3000) return await report(id,false);
    const current=await post('/poll',{});
    if (current.id!==id || current.remaining<500 || closed) return;
    let result;
    try { result=remote?await remote.run(action,approval):await page('execute',action); } catch { return await report(id,false); }
    await report(id,true,result);
  } catch { disconnected(); }
}

$('stop').onclick=()=>stop('已停止共享。可关闭本窗口。');
$('allow').onclick=()=>decide(true);
$('reject').onclick=()=>decide(false);
addEventListener('pagehide',()=>stop(''));
chrome.tabs.onRemoved.addListener(id=>{
  if(multi)remote?.forget(id);
  else if(id===tabId)stop('标签页已关闭。');
});
chrome.tabs.onUpdated.addListener((id,info)=>{
  if(multi){
    if(info.status==='loading'||info.url)remote?.forget(id);
  }else if(id===tabId&&(info.status==='loading'||info.url&&info.url!==pageUrl))stop('页面已切换。请重新授权。');
});
chrome.permissions.onRemoved.addListener(()=>{if(remote)stop('浏览器权限已更改，请重新连接。');});
async function connect(data,code){
  const session=await post('/pair',{...data,name:$('name').value.trim()},code);
  $('code').value='';
  if(closed){await post('/stop',{},session.key);return;}
  key=session.key;
  if(multi){
    if(session.device.scope!==data.scope){stop('主机版本过旧，请更新主机。');return;}
    remote=browser(data,onPage,()=>!closed&&!!key);
    $('site').textContent=data.scope==='all'?'全部普通网站 · 当前浏览器配置':data.sites.join('\n');
  }
  $('pair').hidden=true;
  $('session').hidden=false;
  $('message').textContent='';
  $('status').className='live';
  $('status').textContent='共享中';
  $('connected').textContent=session.device.name+' · '+session.device.id.slice(0,12)+'…\n正在共享可见文字。请保留此窗口。';
  void poll();
}
$('pair').onsubmit=async event=>{
  event.preventDefault();
  $('start').disabled=true;
  $('message').textContent='';
  try{
    const code=$('code').value.trim();
    if(!multi){
      const {site}=await page('identify');
      return await connect({site},code);
    }
    const {scope,nonce}=invitation;
    const data={scope,sites:scope==='sites'?siteList($('sites').value):[]};
    if(!await permission(data,true))throw Error('ACCESS_REVOKED');
    if($('remember').checked)await remember(data,nonce,code);
    await connect(data,code);
  }catch(e){
    $('message').textContent=e.message==='ACCESS_REVOKED'?'未授予网站访问权限。':
      e.message==='OUT_OF_SCOPE'||e instanceof TypeError&&e.message.includes('URL')?'请填写完整网站来源，例如 https://example.com ，不要带路径。':
      '配对失败。请检查连接、设备名称和配对码。';
    $('start').disabled=false;
  }
};
async function init(){
  if(!multi){
    const identified=await page('identify');
    pageUrl=identified.url;
    $('site').textContent=identified.site;
  }else{
    $('pair').hidden=true;
    invitation=await challenge();
    const sites=invitation.scope==='sites';
    if(!sites&&invitation.scope!=='all')throw Error();
    $('heading').textContent=sites?'共享指定网站':'共享全部网站';
    $('site').textContent=sites?'只共享所列网站，包含全部路径':'此浏览器配置下已打开和新开的普通网页';
    $('name').value=invitation.name;
    $('footer').textContent='关闭本窗口或在应用中停止共享即可断开。';
    $('explain').textContent='允许读取已登录页面、打开网址、切换标签、滚动、点击普通链接和填写搜索框。其他点击和填写需确认。网页操作可能产生实际后果。';
    $('save').hidden=false;
    $('origins').hidden=!sites;
    $('sites').required=sites;
    if(params.has('wake')){
      const wake=Number(params.get('wake'));
      const tab=await chrome.tabs.get(wake).catch(()=>null);
      if(tab?.url==='http://127.0.0.1:27862/start'){
        const tabs=await chrome.tabs.query({windowId:tab.windowId});
        if(tabs.length===1)await chrome.tabs.create({windowId:tab.windowId,active:false});
        await chrome.tabs.remove(wake);
      }
    }
    try{
      const saved=await resume(invitation);
      if(saved)return await connect(saved.grant,saved.code);
    }catch{ $('message').textContent='自动配对未完成，请手动输入配对码。'; }
    $('pair').hidden=false;
  }
  $('start').disabled=false;
}
try{await init();}catch{
  stop(multi?'请先在 Codex Devices 中开始浏览器共享。':'请在要共享的普通 HTTP 或 HTTPS 网页上点击扩展图标。');
}
