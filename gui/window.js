const $=id=>document.getElementById(id);
const api=window.devices;
$('ego').hidden=!api.supportsEgo;
const art={
  chat:'M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-6 4V5a2 2 0 0 1 1-2z M7 9h10m-10 4h6',
  desktop:'M3 4h18v13H3z M8 21h8m-4-4v4',
  globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20',
  gear:'M9 3h6l.6 2.7 2 .9L20 6l2 5-2.1 1.5-.4 2.1 1 2.6-4.2 3-2.1-1.5h-4.4l-2.1 1.5-4.2-3 1-2.6-.4-2.1L2 11l2-5 2.4.6 2-.9z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  plus:'M12 5v14M5 12h14',cross:'M6 6l12 12M18 6 6 18',
  folder:'M2 7V5a1.5 1.5 0 0 1 1.5-1.5H9l3 3h8A2 2 0 0 1 22 8.5v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7zM2 10h20',
  app:'M4 3h5v6H3V4a1 1 0 0 1 1-1z M15 3h5a1 1 0 0 1 1 1v5h-6z M3 15h6v6H4a1 1 0 0 1-1-1z M15 15h6v5a1 1 0 0 1-1 1h-5z'
};
function icon(name){
  const holder=document.createElement('i');
  holder.setAttribute('aria-hidden','true');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  for(const [attr,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-linecap':'round','stroke-linejoin':'round','stroke-width':'1.7'}))
    svg.setAttribute(attr,value);
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',art[name]);svg.append(path);holder.append(svg);return holder;
}
document.querySelectorAll('[data-icon]').forEach(el=>el.replaceWith(icon(el.dataset.icon)));
let state,web=false,reviewId,fleetOpen=false,chatOpen=false;
const labels={idle:'未共享',connecting:'正在连接',pairing:'等待配对',active:'共享中',retrying:'等待重连'};
const accessScope=kind=>kind==='blender'?'始终允许这台服务器发送工程、调用 Blender 渲染并取回 PNG。工程可能访问本机其他文件，只接收可信工程。':kind==='app'?'始终允许对此应用启动、聚焦、读取界面、点击、填写和关闭，包括可能触发的命令。':
  '始终允许此文件夹及其子目录的写入、替换、移动、暂存和恢复，包括隐藏文件。';
let policyId;
function policy(item){
  if(item.always)return send('trust',{id:item.id,enabled:false});
  policyId=item.id;
  text('policyTarget',state.settings.target+'\n'+item.path);
  text('policyScope',accessScope(item.kind));
  $('policy').showModal();
}
const verbs={agentTask:'把此任务发给本机 Agent',agentNext:'继续上次 Agent 对话',agentTool:'Agent 本次工具操作',setNamed:'按名称填写唯一控件',pressNamed:'按名称按下唯一控件',receive:'从其他设备接收新文件',begin:'调用 Blender 渲染单帧并返回 PNG',save:'接收新的渲染结果',open:'打开网址',navigate:'跳转网页',click:'点击网页控件',fill:'填写网页',launch:'启动应用',focus:'切到前台',inspect:'读取窗口文字和控件',set:'填写控件',press:'点击控件',close:'关闭应用',
  mkdir:'创建目录',write:'写入文件',move:'移动项目',trash:'移入暂存区',copy:'复制文件',restore:'恢复项目'};
const el=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
const text=(id,value)=>{$(id).textContent=value;};
async function send(op,data){
  const result=await api.request(op,data);
  if(result?.state)render(result.state);
  if(!result||result.error){
    const message=result?.error||'连接不可用，请重新打开应用。';
    if($('confirm').open)text('saveError',message);
    else if($('webAccess').open)text('webIssue',message);
    else if($('prefs').open)text('issue',message);
    else {text('notice',message);$('notice').hidden=false;}
    return false;
  }
  return true;
}
function list(id,kind,help,locked){
  const group=$(id),items=state.items.filter(item=>item.kind===kind);
  const key=JSON.stringify([items,locked]);
  if(group.dataset.key===key)return;
  group.dataset.key=key;
  group.replaceChildren();
  if(!items.length) {
    const row=el('li','');row.className='empty';
    row.append(icon(kind==='blender'?'app':kind),el('span',help));group.append(row);
  }
  for(const item of items) {
    const row=el('li',''),details=el('div',''),p=el('span',item.path);
    p.className='path';
    details.append(el('strong',item.label),p);row.append(icon(kind==='blender'?'app':kind),details);
    const mode=el('button',item.write?'读写':'只读');
    mode.className='permission'+(item.write?' edit':'');
    if(kind==='folder'){
      mode.disabled=locked;
      mode.title=item.write?'改为只读':'改为读写';
      mode.setAttribute('aria-label',item.label+'，'+mode.textContent+'，点击'+mode.title);
      mode.onclick=()=>send('toggle',item.id);
      row.append(mode);
    }
    if(kind==='app'||kind==='blender'||item.write){
      const permission=el('button',item.always?'始终允许 · 撤销':'逐次确认 · 更改');
      permission.className='access'+(item.always?' saved':'');
      permission.title=item.always?(locked?'撤销并停止本机共享':'改回逐次确认'):'改为始终允许';
      permission.setAttribute('aria-label',item.label+'，'+permission.title);
      permission.onclick=()=>policy(item);
      row.append(permission);
    }
    const remove=el('button','');remove.className='plain';remove.disabled=locked;remove.title='移除 '+item.label;
    remove.setAttribute('aria-label',remove.title);remove.append(icon('cross'));
    remove.onclick=()=>send('remove',item.id);
    row.append(remove);group.append(row);
  }
}
function tick(){
  const review=state?.review;
  if(review){
    const left=Math.max(0,Math.ceil((review.until-Date.now())/1000));
    text('countdown',left+' 秒后拒绝');
    $('allow').disabled=$('always').disabled=left===0;
  }
  if(state?.browser.phase==='pairing') {
    const left=Math.max(0,Math.ceil((state.browser.until-Date.now())/1000));
    text('pairText',(state.saved?.scope===state.scope?'正在连接已关联的浏览器。':'把配对码粘贴到扩展窗口，点「开始共享」。')+' 剩余 '+left+' 秒。');
  }
}
function consent(review) {
  if(!review){
    reviewId=null;
    if($('confirm').open)$('confirm').close();
    return;
  }
  if(review.id===reviewId)return;
  reviewId=review.id;
  window.chatDismiss?.();
  for(const id of ['batchComposer','agentManager','jobComposer','jobResult'])if($(id).open)$(id).close();
  if($('checkFleet').open)$('checkFleet').close();
  if($('policy').open)$('policy').close();
  if($('webAccess').open)$('webAccess').close();
  $('always').hidden=!review.persist;
  text('scopeNote',review.persist?accessScope(review.persist)+' 仅对 '+state.settings.target+' 生效。':'');
  text('saveError','');
  text('request','允许'+(review.replace?'替换文件':verbs[review.op])+'？');
  const box=$('details');box.replaceChildren();
  for(const [label,value] of [['授权目标',review.path],['相对路径',review.relative],['目标路径',review.to],
    ['控件',review.control&&review.control.role+' · '+review.control.label],
    [['begin','save','receive','agentTask','agentNext','agentTool'].includes(review.op)?'任务信息':review.encoding==='base64'?'文件内容（Base64）':'写入内容',review.text]]){
    if(value===undefined)continue;
    const safe=String(value).replace(/[\u202a-\u202e\u2066-\u2069]/g,'�');
    box.append(el('dt',label),el('dd',safe||'（空内容）'));
  }
  box.scrollTop=0;tick();
  if(!$('confirm').open)$('confirm').showModal();
  $('deny').focus();
}
function render(s) {
  const changed=fleetOpen&&state&&(state.settings.target!==s.settings.target||state.suspended!==s.suspended);
  const resetChat=chatOpen&&state&&(state.settings.target!==s.settings.target||state.suspended!==s.suspended);
  state=s;
  if(resetChat)window.chatReset?.();
  window.chatState?.(s);
  if(changed){leaveFleet();if(!s.suspended)void refreshPanel();}
  const d=s.desktop,b=s.browser,locked=d.phase!=='idle',busy=b.phase!=='idle',n=s.items.length;
  const settings=s.settings;
  text('device',settings.name+' · '+(settings.target||'待配置服务器'));
  $('local').hidden=chatOpen||fleetOpen||web;$('web').hidden=chatOpen||fleetOpen||!web;
  $('collaboration').hidden=!chatOpen;
  $('chatTab').setAttribute('aria-pressed',String(chatOpen));
  $('chatTab').querySelector('b').className=s.workers?.some(w=>w.phase!=='error')?'live':'';
  $('fleet').hidden=!fleetOpen;
  document.querySelector('footer').hidden=fleetOpen||chatOpen;
  $('fleetTab').setAttribute('aria-pressed',String(fleetOpen));
  for(const [id,selected,active,status,item] of [['localTab',!web,locked,'status',d],['webTab',web,busy,'webStatus',b]]){
    $(id).setAttribute('aria-pressed',selected&&!fleetOpen&&!chatOpen?'true':'false');
    $(id).querySelector('b').className=active?'live':'';
    text(status,labels[item.phase]);$(status).dataset.phase=item.phase;
  }
  const error=web?b.message:d.phase!=='active'?d.message:'';
  $('notice').hidden=!error;text('notice',error);
  $('remember').checked=settings.remember;
  $('remember').disabled=locked||busy||!!s.workers?.length;
  $('addFolder').disabled=$('addApp').disabled=locked||n>=16;
  list('folders','folder','添加后默认只读，点击「只读」可切换为读写。',locked);
  list('apps','app','选择应用后，可改为始终允许。',locked);
  const enabled=s.items.some(item=>item.kind==='blender');
  $('addBlender').disabled=locked||n>=16||enabled;
  list('blenders','blender','只在渲染机上选择 Blender。发起电脑只需共享读写文件夹。',locked);
  const r=s.render,bar=$('renderProgress');
  bar.hidden=!r;
  if(r?.progress)bar.value=r.progress;
  else bar.removeAttribute('value');
  const stages={uploading:'正在接收工程',rendering:'正在渲染',ready:'正在回传',failed:'渲染失败'};
  text('renderState',r?r.client+' · '+r.scene+' · 第 '+r.frame+' 帧 · '+stages[r.phase]+
    (r.progress?' '+r.progress+'%':''):enabled?'仅接收可信工程。Blender 可访问本机其他文件。停止共享会取消渲染。':'');
  text('activity',d.phase==='active'?d.message:'');
  const ego=s.engine==='ego',detected=s.profiles.length>0;
  $('egoPanel').hidden=!ego;$('chromePanel').hidden=ego;
  for(const engine of ['ego','chrome']){
    $(engine).setAttribute('aria-pressed',String(engine===s.engine));
    $(engine).disabled=busy||s.detecting;
  }
  $('scan').disabled=busy;
  text('scan',s.detecting?'取消检测':detected?'重新检测':'检测 ego(lite)');
  const profile=$('egoProfile');
  profile.replaceChildren(new Option(detected?'请选择专用 Profile':'请先检测浏览器',''));
  profile.options[0].disabled=true;
  for(const p of s.profiles){
    const duplicate=s.profiles.some(o=>o.id!==p.id&&o.name===p.name);
    profile.add(new Option((p.name||p.id)+(duplicate?' · '+p.id:'')+(p.isDefault?'（默认）':''),p.id));
  }
  profile.value=s.profileId;
  if(!detected)profile.selectedIndex=0;
  profile.disabled=busy||s.detecting||!detected;
  text('egoHelp',s.detecting?'正在读取本机 Profile，最多等待 45 秒。若弹出欢迎窗口，请先完成初始设置。':!detected&&b.message?
    '请根据上方提示处理后重新检测。反馈故障时只需提供错误码，无需发送 Profile 名称。':!detected?
    '请先打开 ego(lite) 完成初始设置，再点检测。无需安装扩展或输入配对码。':
    '请使用专门给 Codex 的 Profile。选择会保存在这台电脑上，每次共享由你手动开启。');
  text('spaceTitle',b.space?'共享中 · '+b.space:'本次共享范围');
  $('egoPermissions').disabled=busy||!settings.target||!s.profileId||!detected||s.detecting;
  text('spaceInfo',(s.egoAccess.ports.length?'允许本机 127.0.0.1 端口 '+s.egoAccess.ports.join('、')+'。':'本机网页未开放。')+
    (s.egoAccess.always?'普通点击与填写已始终允许。':'可自动访问普通网站、读取页面、点击普通链接和填写搜索框，其他操作需确认。'));
  $('pair').hidden=b.phase!=='pairing';
  $('pair').querySelector('code').textContent=b.code||'';
  const single=s.scope==='single',linked=s.saved?.scope===s.scope;
  $('range').value=s.scope;
  $('range').disabled=busy;
  $('forget').hidden=!s.saved;
  $('forget').disabled=busy;
  text('rangeInfo',single?'仅共享当前页面。点击和填写逐次确认，刷新或离开此页即停止。':
    (s.scope==='all'?'包括已登录的普通网页和新标签页。':'仅限扩展中指定的网址来源，包含该网站下的所有路径。')+
    '允许自动打开、读取、滚动和搜索。提交等操作需确认。');
  text('pairTitle',b.phase==='active'?'浏览器已共享':b.phase==='pairing'?'一次性配对码':linked?'已关联浏览器':'连接浏览器');
  if(b.phase!=='pairing')text('pairText',b.phase==='active'?'保持扩展窗口打开，在其中确认操作。可随时停止共享。':
    single?'获取配对码后，到目标网页点击 Codex Devices 扩展图标。':
    linked?'点开始后自动打开 Chrome，沿用已保存的授权。'+s.saved.sites.join('、'):
    '点开始后自动打开 Chrome。首次配对可选「记住此浏览器」，下次无需输入配对码。');
  const current=web?b:d,on=web?busy:locked;
  const missing=!settings.target;
  text('total',web?ego?'ego(lite) 专用工作区':$('range').selectedOptions[0].textContent:n?(locked?'本次授权 ':'已选择 ')+n+' 项':'尚未选择项目');
  text('hint',missing?'先在设置中填写 SSH 目标。':on?
    (settings.background?'关闭窗口继续共享':'关闭窗口停止共享')+' · '+(settings.keepLocked?'锁屏保持':'锁屏停止'):
    web?'浏览器和本机授权可独立开关。':'点击项目旁的权限按钮可更改授权。');
  const label=current.phase==='connecting'?'取消连接':current.phase==='pairing'?'取消配对':on?'停止共享':missing?'配置服务器':web&&!ego&&single?'获取配对码':'开始共享';
  text('share',label);$('share').disabled=!on&&!missing&&(web?ego&&(!s.profileId||!detected||s.detecting):!n);
  $('share').classList.toggle('stop',on);
  tick();consent(s.review);
}
function settings(){
  const locked=state.desktop.phase!=='idle'||state.browser.phase!=='idle'||!!state.workers?.length;
  for(const k of ['name','target','desktopSlot','browserSlot']){
    $(k).value=state.settings[k];$(k).disabled=locked||(k==='target'&&state.pinned);
  }
  for(const k of ['background','keepLocked','reconnect']){
    $(k).checked=state.settings[k];$(k).disabled=locked;
  }
  $('save').disabled=$('import').disabled=locked;
  text('profile',locked?'停止共享和接单后可编辑设置。':state.pinned?'已使用专属配置验证服务器身份。':'填写已验证的 SSH 目标，或导入可信的 desktop.json。');
  text('issue','');$('prefs').showModal();
}
for(const id of ['desktopSlot','browserSlot'])for(let i=1;i<=16;i++)$(id).add(new Option(i,i));
$('settings').onclick=settings;
$('cancel').onclick=()=>$('prefs').close();
$('form').onsubmit=async e=>{
  e.preventDefault();
  if(await send('settings',{...state.settings,name:$('name').value.trim(),target:$('target').value.trim(),
    background:$('background').checked,keepLocked:$('keepLocked').checked,reconnect:$('reconnect').checked,
    desktopSlot:+$('desktopSlot').value,browserSlot:+$('browserSlot').value}))$('prefs').close();
};
$('import').onclick=async()=>{if(await send('pick','config')&&state.pinned)$('prefs').close();};
$('remember').onchange=e=>send('settings',{...state.settings,remember:e.target.checked});
$('localTab').onclick=()=>switchView('local');
$('webTab').onclick=()=>switchView('web');
$('fleetTab').onclick=()=>switchView('fleet');
$('addBlender').onclick=()=>send('pick','blender');
$('addApp').onclick=()=>send('pick','app');
$('addFolder').onclick=()=>send('pick','folder');
$('extension').onclick=()=>send('extension');
for(const id of ['ego','chrome'])$(id).onclick=()=>send('engine',id);
$('scan').onclick=()=>send(state.detecting?'cancelScan':'scan');
$('egoProfile').onchange=e=>send('profile',e.target.value);
let webIdentity;
$('egoPermissions').onclick=()=>{
  webIdentity={target:state.settings.target,profileId:state.profileId};
  text('webTarget',webIdentity.target+' · '+$('egoProfile').selectedOptions[0].textContent);
  $('ports').value=state.egoAccess.ports.join(', ');
  $('autoWeb').checked=state.egoAccess.always;
  text('webIssue','');
  $('webAccess').showModal();
};
$('webCancel').onclick=()=>$('webAccess').close();
$('webForm').onsubmit=async event=>{
  event.preventDefault();
  const list=$('ports').value.trim();
  if(list&&!/^\d{4,5}(\s*[,，]\s*\d{4,5})*$/.test(list))return text('webIssue','只填写端口号，例如 8080。');
  const ports=list?list.split(/[,，]/).map(Number):[];
  if(await send('egoAccess',{...webIdentity,ports,always:$('autoWeb').checked}))$('webAccess').close();
};
$('range').onchange=()=>send('scope',$('range').value);
$('forget').onclick=()=>send('forget');
$('copy').onclick=async()=>{if(await send('copy')){text('copy','已复制');setTimeout(()=>text('copy','复制配对码'),1800);}};
$('share').onclick=()=>{
  if(!state.settings.target)return settings();
  const type=web?'browser':'desktop';
  return send(state[type].phase==='idle'?'start':'stop',type);
};
$('deny').onclick=()=>send('answer',{id:reviewId,yes:false});
$('allow').onclick=()=>send('answer',{id:reviewId,yes:true});
$('always').onclick=()=>send('answer',{id:reviewId,yes:true,always:true});
$('policyCancel').onclick=()=>$('policy').close();
$('policySave').onclick=()=>{
  $('policy').close();
  void send('trust',{id:policyId,enabled:true});
};
$('confirm').oncancel=e=>{e.preventDefault();$('deny').click();};
api.listen(render);
setInterval(tick,500);
void send('state');
