import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';

export function locateEgo(home=os.homedir(),system='/Applications',bin='/usr/local/bin'){
  const helper='ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser';
  const paths=[path.join(home,'.local/bin/ego-browser'),path.join(bin,'ego-browser')];
  for(const file of paths){
    try{
      const real=fs.realpathSync(file);
      if(!real.endsWith('/Helpers/ego-browser')||!real.includes('/ego lite.app/Contents/Frameworks/'))continue;
      fs.accessSync(real,fs.constants.X_OK);
      if(fs.statSync(real).isFile())return file;
    }catch{}
  }
  // The bundled executable can wait indefinitely before onboarding. Only use
  // the CLI registered by ego(lite) after its setup has completed.
  if([system,path.join(home,'Applications')].some(dir=>fs.existsSync(path.join(dir,helper))))
    throw Error('已找到 ego(lite)，尚未检测到已注册的 ego-browser。请在欢迎窗口完成初始设置后重新检测。');
  throw Error('未找到 ego-browser。请安装 Intel 版 ego(lite)，打开一次并完成初始设置。');
}

// Only the fixed Profile probe may travel in argv. All task data stays on stdin.
export function cliScript(payload,marker){
  const probe=payload.op==='profiles';
  // In Node's automatic script detection, "await (fn)()" can parse as a
  // call to a variable named await. Await a named function in both modes.
  const input=probe?'':'JSON.parse(decodeURIComponent("'+encodeURIComponent(JSON.stringify(payload))+'"))';
  const task=probe?'':'const devicesTask=('+egoRound.toString()+');\n';
  const invoke=probe?'devicesProfiles()':'devicesTask('+input+',('+documentAction.toString()+'),devicesProfiles)';
  return 'const devicesProfiles=('+profileList.toString()+');\n'+task+
    'const devicesReply=await '+invoke+'.catch(()=>({error:"EGO_UNAVAILABLE"}));\n'+
    'console.log("'+marker+'"+encodeURIComponent(JSON.stringify(devicesReply))+"'+marker+'");\n';
}

function decodeReply(text,diagnostic,marker,code,termination){
  const start=text.indexOf(marker),end=text.indexOf(marker,start+marker.length);
  if(start<0||end<0){
    const report=diagnostic+'\n'+text.slice(0,8192);
    if(/onboarding|setup window|完成初始设置/i.test(report))throw Error('ONBOARDING');
    if(/permission denied|operation not permitted|not authorized/i.test(report))throw Error('CLI_DENIED');
    if(/await is not defined|await is only valid/i.test(report))throw Error('CLI_AWAIT');
    if(/syntaxerror/i.test(report))throw Error('CLI_SYNTAX');
    if(/referenceerror|is not defined/i.test(report))throw Error('CLI_REFERENCE');
    if(/connection refused|failed to connect|could not connect|not running/i.test(report))throw Error('CLI_CONNECT');
    if(termination||code!==0)throw Error('CLI_EXIT');
    throw Error('CLI_NO_REPLY');
  }
  if(code!==0)throw Error('CLI_EXIT');
  let value;
  try{value=JSON.parse(decodeURIComponent(text.slice(start+marker.length,end)));}
  catch{throw Error('CLI_FORMAT');}
  if(!value||typeof value!=='object')throw Error('CLI_FORMAT');
  if(value.error)throw Error(value.error);
  return value;
}

export function runner(file=locateEgo(),diagnose=()=>{}){
  return (payload,signal,{retry=false}={})=>new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const marker='DEVICES_'+randomUUID()+'_';
    const detect=payload.op==='profiles';
    const script=cliScript(payload,marker);
    const useEval=detect&&!retry;
    const proc=spawn(file,useEval?['nodejs','-e',script]:['nodejs'],{
      stdio:[useEval?'ignore':'pipe','pipe','pipe'],signal,windowsHide:true,
      killSignal:'SIGKILL',cwd:os.homedir()});
    let text='',diagnostic='',finished=false;
    // A browser launched on demand can keep the CLI output pipes open.
    // Limit our wait even if the launcher has already exited.
    function stop(error){
      if(finished)return;
      finished=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      if(proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGKILL');
      proc.stdout.destroy();
      proc.stderr.destroy();
      reject(error);
    }
    const cancel=()=>stop(signal.reason);
    const timer=setTimeout(()=>stop(Error('CLI_TIMEOUT')),detect?(retry?24000:19000):23000);
    signal.addEventListener('abort',cancel,{once:true});
    proc.stdin?.on('error',()=>{});
    function finish(code,termination){
      if(finished)return;
      finished=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      proc.stdout.destroy();
      proc.stderr.destroy();
      try{
        signal.throwIfAborted();
        const reply=text.includes(marker)?text:diagnostic;
        diagnose({code,termination,received:reply.includes(marker),stdout:text.length,stderr:diagnostic.length});
        resolve(decodeReply(reply,text.slice(0,8192)+diagnostic.slice(0,8192),marker,code,termination));
      }catch(e){reject(e);}
    }
    function complete(){
      if(proc.exitCode!==0)return;
      if([text,diagnostic].some(s=>s.indexOf(marker)>=0&&s.lastIndexOf(marker)>s.indexOf(marker)))finish(0,null);
    }
    for(const stream of [proc.stdout,proc.stderr]){
      stream.setEncoding('utf8');
      stream.on('error',()=>stop(Error('CLI_EXIT')));
      stream.on('data',s=>{
        if(stream===proc.stdout)text+=s;
        else diagnostic+=s;
        if(text.length+diagnostic.length>2*1024*1024)stop(Error('CLI_FORMAT'));
        else complete();
      });
    }
    proc.once('error',e=>stop(Error(['EPERM','EACCES'].includes(e.code)?'CLI_DENIED':'CLI_START')));
    proc.once('exit',complete);
    proc.once('close',finish);
    proc.stdin?.end(script);
  });
}

export async function profileList(){
  if(typeof listTaskSpaces!=='function'||typeof taskSpace!=='function'&&
     (typeof createTaskSpace!=='function'||typeof useTaskSpace!=='function'))return {error:'NO_SPACES'};
  const helper=typeof profiles==='function'?profiles:globalThis.ego?.helpers?.profiles;
  const native=globalThis.ego;
  if(typeof helper!=='function'&&typeof native?.listProfiles!=='function')return {error:'NO_PROFILES'};
  let rows;
  try{
    const reply=typeof helper==='function'?await helper():await native.listProfiles();
    rows=Array.isArray(reply)?reply:reply?.profiles;
  }catch(e){
    if(/onboarding|setup window|完成初始设置/i.test(e.message))return {error:'ONBOARDING'};
    return {error:'PROFILE_QUERY'};
  }
  if(!Array.isArray(rows))return {error:'PROFILE_FORMAT'};
  if(!rows.length)return {error:'PROFILE_EMPTY'};
  const ids=new Set(),items=[];
  for(const row of rows){
    const {id,name,isDefault}=row||{};
    if(typeof id!=='string'||!id||ids.has(id)||typeof name!=='string')return {error:'PROFILE_FORMAT'};
    ids.add(id);
    items.push({id,name,isDefault:isDefault===true});
  }
  return {items};
}

// Runs in ego-browser's local Node.js runtime. Never claim a user space or
// fall back to a default profile when the selected one is unavailable.
export async function egoRound(input,dom,readList=profileList){
  const {op,space,profileId,name,tab,url,action}=input;
  const denied={error:'ACCESS_REVOKED'};
  const blocked={error:'OUT_OF_SCOPE'};
  const stale={error:'REFRESH_SNAPSHOT'};
  function web(value){
    try{
      const u=new URL(value);
      const host=u.hostname.replace(/\.$/,'');
      if(u.hostname==='127.0.0.1'&&u.protocol==='http:'&&!u.username&&!u.password&&u.port&&
        /^http:\/\/127\.0\.0\.1:\d{4,5}(?:[/?#]|$)/i.test(value)&&input.ports?.includes(Number(u.port)))return u;
      if(!/^https?:$/.test(u.protocol)||u.username||u.password||!host.includes('.')||
        /^(localhost$|.*\.localhost$|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|chromewebstore\.google\.com$|chrome\.google\.com$)/i.test(host)||
        ['27861','27862'].includes(u.port))return null;
      return u;
    }catch{return null;}
  }
  async function owned(id){
    const current=(await listTaskSpaces()).find(item=>item.id===id);
    return current&&current.name===name&&current.profileId===profileId&&current.ownership==='agent';
  }
  if(op==='start'){
    const found=await readList();
    if(found.error)return found;
    if(!profileId||!found.items.some(p=>p.id===profileId))return denied;
    const task=typeof createTaskSpace==='function'?await createTaskSpace(name,{profileId}):await taskSpace(name,{profileId});
    const id=task.spaceId??task.id;
    if(!Number.isSafeInteger(id)||!await owned(id))return denied;
    return {space:id};
  }
  if(!Number.isSafeInteger(space)||!await owned(space))return denied;
  const task=typeof useTaskSpace==='function'?await useTaskSpace(space):await taskSpace(space);
  if((task.spaceId??task.id)!==space||task.name!==name||task.ownership!=='agent')return denied;
  if(op==='release'){
    await task.handOff();
    return {released:true};
  }
  const tabs=(await task.tabs()).filter(t=>/^p[1-9]\d*$/.test(t.label));
  if(op==='check')return {ready:true};
  if(op==='tabs')return {tabs:tabs.filter(t=>web(t.url)).slice(0,100).map(t=>({
    tab:Number(t.label.slice(1)),active:!!t.active,title:String(t.title||'').slice(0,200),site:web(t.url).origin
  }))};
  if(op==='open'){
    if(!web(url))return blocked;
    const first=tabs.find(t=>t.label==='p1'&&['','about:blank','chrome://newtab/'].includes(t.url));
    const page=first?task.page('p1'):await task.newPage();
    await page.goto(url);
    return web(await page.url())?{tab:Number(page.label.slice(1)),requested:true}:blocked;
  }
  const item=tabs.find(t=>t.label==='p'+tab);
  if(!item)return {error:'TAB_UNAVAILABLE'};
  const page=task.page(item.label);
  const current=await page.url();
  const site=web(current);
  if(!site)return blocked;
  if(op==='navigate'){
    if(!web(url))return blocked;
    await page.goto(url);
    return web(await page.url())?{tab,requested:true}:blocked;
  }
  if(op==='reload'){await page.reload();return {tab,requested:true};}
  if(op==='focus'){await page.cdp('Page.bringToFront');return {tab};}
  if(!['snapshot','scroll','click','fill'].includes(op))return blocked;
  if(input.ref&&input.ref.url!==current)return stale;
  const value=await page.evaluate(dom,{op,expected:current,action,ref:input.ref,commit:input.commit});
  if(!value||value.error)return stale;
  if(value.href&&!web(value.href))return blocked;
  return {tab,site:site.origin,...value};
}

// Bind controls to their document and options across separate CLI rounds.
export function documentAction({op,expected,action,ref,commit}){
  const stale={error:'REFRESH_SNAPSHOT'};
  if(location.href!==expected)return stale;
  if(op==='scroll'){
    window.scrollBy({top:action.dy,behavior:'instant'});
    return {y:scrollY,height:document.documentElement.scrollHeight};
  }
  const selector='a[href],button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="switch"]';
  const nodes=[],texts=[document.body?.innerText||''];
  function visible(n){
    return n?.isConnected&&n.getClientRects().length&&n.ownerDocument.defaultView.getComputedStyle(n).visibility==='visible'&&
      !n.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"]')&&!n.matches(':disabled');
  }
  function collect(root,depth){
    if(depth>6||nodes.length>=5000)return;
    for(const n of root.querySelectorAll('*')){
      if(nodes.length>=5000)break;
      if(n.matches(selector))nodes.push(n);
      if(n.shadowRoot&&visible(n))collect(n.shadowRoot,depth+1);
      if(n.localName==='iframe'&&!n.hasAttribute('sandbox')&&visible(n)){
        const doc=n.contentDocument;
        if(doc?.body&&doc.location.origin===location.origin){
          texts.push(doc.body.innerText);
          collect(doc,depth+1);
        }
      }
    }
  }
  collect(document,0);
  function inspect(n){
    if(!visible(n))return;
    const field=n.matches('input,textarea,select'),select=n.localName==='select';
    const toggle=n.matches('input[type=checkbox],input[type=radio]');
    const label=(n.ariaLabel||n.labels?.[0]?.innerText||n.placeholder||n.title||
      (!field&&n.innerText)||n.querySelector('img[alt]')?.alt||n.id||n.name||'').trim().slice(0,160);
    if(field&&(n.readOnly||(!toggle&&!['search','text','textarea','date','month','number','select-one'].includes(n.type))||
       /password|passcode|cc-|one-time-code|otp|密码|验证码/i.test([n.autocomplete,n.name,n.id,n.placeholder,label].join(' '))))return;
    const link=n.localName==='a';
    if(link&&!['http:','https:'].includes(n.protocol))return;
    if(!label&&!field)return;
    const kind=field&&!toggle?'fill':'click';
    const href=link?n.href:'';
    const simple=field?n.type==='search'||/^(search|搜索|搜尋)$/i.test(label):
      link&&!n.hasAttribute('download')&&!n.hasAttribute('onclick')&&!n.closest('form')&&!n.getAttribute('role');
    const choices=select?Array.from(n.options).filter(o=>!o.matches(':disabled')&&!o.closest('[hidden]')):undefined;
    const checked=toggle?n.checked:undefined;
    const signature=JSON.stringify([n.ownerDocument.defaultView.performance.timeOrigin,n.ownerDocument.URL,
      kind,label,href,simple,n.localName,n.id,n.name,n.type,n.target,n.form?.action,checked,
      n.getAttribute('formaction'),n.getAttribute('onclick'),n.getAttribute('onchange'),n.innerText?.slice(0,512),
      choices?.map(o=>[o.label,o.value,o.selected])]);
    if(signature.length>8000)return;
    return {kind,label,href,simple,signature,choices,checked};
  }
  if(op==='snapshot'){
    const controls=[];
    let budget=2400;
    for(let i=0;i<nodes.length&&controls.length<100;i++){
      const info=inspect(nodes[i]);
      if(!info)continue;
      const options=info.choices?.slice(0,30).map(o=>o.label).filter(s=>{
        if(!s||s.length>80||s.length>budget)return false;
        budget-=s.length;
        return true;
      });
      controls.push({index:i,tag:nodes[i].localName,kind:info.kind,label:info.label,signature:info.signature,
        type:nodes[i].type,options,checked:info.checked});
    }
    return {title:document.title.slice(0,200),text:texts.join('\n').slice(0,12000),
      controls,stamp:performance.timeOrigin,url:location.href};
  }
  if(!ref||ref.stamp!==performance.timeOrigin)return stale;
  const n=nodes[ref.index],info=inspect(n);
  if(!info||info.signature!==ref.signature||op!==info.kind)return stale;
  if(!commit)return {label:info.label,href:info.href,simple:info.simple,context:n.innerText?.slice(0,512),
    submit:!!n.form&&['submit','reset'].includes(n.type),formAction:n.getAttribute('formaction')};
  if(op==='click')n.click();
  else{
    const view=n.ownerDocument.defaultView;
    if(info.choices){
      const matched=info.choices.filter(o=>o.label===action.text);
      if(matched.length!==1)return stale;
      n.selectedIndex=matched[0].index;
    }else{
      const probe=n.cloneNode(false);
      probe.value=action.text;
      if(probe.value!==action.text)return stale;
      const proto=n instanceof view.HTMLInputElement?view.HTMLInputElement.prototype:view.HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(n,action.text);
    }
    n.dispatchEvent(new view.Event('input',{bubbles:true,composed:true}));
    n.dispatchEvent(new view.Event('change',{bubbles:true}));
  }
  return {applied:true};
}
