import {planFrames} from '../desktop/frames.mjs';

const selected=id=>Array.from($(id).querySelectorAll('input[type=checkbox]:checked'),e=>e.value);
const online=id=>snapshot.devices.find(d=>d.id===id);
function pick(d,detail){
  const row=el('div',''),label=el('label',''),box=el('input',''),info=el('div','');
  box.type='checkbox';box.value=d.id;
  info.append(el('strong',deviceLabel(d)),el('small',detail));
  label.append(box,info);row.append(label);
  return {row,box};
}
function actions(d){
  if(d.type!=='desktop')return d.scope?
    [['查看标签页',{kind:'browser',op:'tabs'}],['打开网页',{kind:'browser',op:'open'},'url','https://example.com']]:
    [['读取当前标签页',{kind:'snapshot'}]];
  return d.grants.flatMap(g=>{
    const app={kind:'app',grant:g.id},file={kind:'files',grant:g.id};
    if(g.kind==='folder')return [
      ['列出目录 · '+g.label,{...file,op:'list'},'path','.'],
      ...(g.write?[['新建目录 · '+g.label,{...file,op:'mkdir'},'path','folder']]:[])
    ];
    if(g.kind==='app')return [['读取界面 · '+g.label,{...app,op:'inspect'}],
      ['启动应用 · '+g.label,{...app,op:'launch'}],['切换到应用 · '+g.label,{...app,op:'focus'}]];
    return [];
  });
}
function workflow(d){
  const options=actions(d);
  if(!options.length)return;
  const {row,box}=pick(d,describeDevice(d));
  const select=el('select',''),field=el('input',''),line=el('div','');
  line.className='actionLine';line.hidden=true;
  select.setAttribute('aria-label',deviceLabel(d)+' 的操作');
  options.forEach(([label],i)=>select.add(new Option(label,i)));
  field.autocomplete='off';
  function change(){
    const [label,,key,placeholder]=options[+select.value];
    field.disabled=field.hidden=!key;
    field.maxLength=key==='url'?2048:1024;
    field.placeholder=placeholder||'';field.value=placeholder==='.'?'.':'';
    field.setAttribute('aria-label',label+' 的参数');
    field.type=key==='url'?'url':'text';
    showPlan();
  }
  select.onchange=change;
  box.onchange=()=>{line.hidden=!box.checked;showPlan();};
  change();line.append(select,field);row.append(line);
  $('batchTargets').append(row);
}
function renderTargets(){
  $('batchTargets').replaceChildren();
  const frames=$('batchType').value==='frames',source=$('frameSource').value.split('|')[0];
  for(const d of snapshot.devices){
    if(d.batchProtocol!==1)continue;
    if(frames){
      if(!d.renderQueue||d.id===source)continue;
      const {pending,capacity}=d.renderQueue;
      const {row,box}=pick(d,'Blender · 可接收 '+(capacity-pending)+' 帧');
      box.disabled=pending>=capacity;
      $('batchTargets').append(row);
    }else if(d.taskQueue&&d.taskQueue.pending<d.taskQueue.capacity)workflow(d);
  }
  if(!$('batchTargets').childElementCount)$('batchTargets').append(el('p',frames?'没有可用的 Blender 渲染端。':'没有可用的应用、目录或浏览器会话。'));
  showPlan();
}
function switchBatch(){
  const frames=$('batchType').value==='frames';
  $('series').hidden=!frames;
  for(const input of $('series').querySelectorAll('select,input'))input.disabled=!frames;
  choices($('frameSource'),folders(true).filter(({d})=>d.renderProtocol===1&&d.batchProtocol===1));
  text('batchHelp',frames?'仅发送已打包的可信工程。每个 # 代表一位帧号，PNG 会写回源目录，不覆盖已有文件。':
    '选 2–8 个会话，每个会话独立执行一项操作。执行时仍遵守目标电脑上的授权。');
  renderTargets();
}
function plan(){
  const ids=selected('batchTargets');
  if($('batchType').value==='frames'){
    const [source,folder]=$('frameSource').value.split('|');
    if(!folder)throw Error('需要一台共享了可写目录的来源设备。');
    if(!ids.length||ids.length>8)throw Error('请选择 1–8 台渲染设备。');
    const args={op:'frames',source,folder,scene:$('frameScene').value,output:$('framePattern').value,
      first:+$('frameFirst').value,last:+$('frameLast').value,workers:ids};
    if(!/\.blend$/i.test(args.scene))throw Error('请输入 .blend 文件相对路径。');
    let frames;
    try{frames=planFrames(snapshot.devices,args);}
    catch(e){throw Error(({'Invalid frame range':'请核对开始帧和结束帧，一次最多 64 帧。',
      'Expected a PNG mask':'请输入包含 1–8 个连续 # 的 PNG 模板。',
      'Insufficient render capacity':'剩余队列容量不足，请缩短帧区间或选择更多渲染设备。'})[e.message]||'请核对渲染队列和帧区间。');}
    const preview=ids.map(id=>deviceLabel(online(id))+' · '+(frames.filter(f=>f.device===id).map(f=>f.frame).join('、')||'暂未分配'));
    return {args,summary:frames.length+' 帧 · '+ids.length+' 个候选渲染端',review:[
      $('frameSource').selectedOptions[0].textContent+' / '+args.scene,'写回 '+args.output,...preview,
      '按提交时的队列重新分配，仅使用勾选的渲染端。'].join('\n')};
  }
  if(ids.length<2||ids.length>8)throw Error('已选 '+ids.length+' 个会话，请选择 2–8 个。');
  const jobs=[],lines=[];
  for(const box of $('batchTargets').querySelectorAll('input[type=checkbox]:checked')){
    const row=box.closest('label').parentElement,select=row.querySelector('select');
    const d=online(box.value),[label,action,key]=actions(d)[+select.value];
    if(key){
      const value=row.querySelector('.actionLine input').value;
      if(!value.trim())throw Error('请填写 '+deviceLabel(d)+' 的操作参数。');
      if(key==='url'){
        let url;
        try{url=new URL(value);}catch{throw Error('请输入完整的网页地址。');}
        if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('请使用不含登录信息的 HTTP(S) 地址。');
        if(d.scope==='sites'&&!d.sites.includes(url.origin))throw Error('网页超出 '+deviceLabel(d)+' 的授权网站范围。');
      }
      action[key]=value;
    }
    jobs.push({device:d.id,steps:[action]});
    lines.push(deviceLabel(d)+' · '+label+(key?' · '+action[key]:''));
  }
  return {args:{op:'dispatch',jobs},summary:jobs.length+' 个会话 · '+jobs.length+' 项操作',review:lines.join('\n')};
}
function showPlan(){
  try{text('batchSummary',plan().summary);$('reviewBatch').disabled=false;}
  catch(e){text('batchSummary',e.message);$('reviewBatch').disabled=true;}
}
$('newBatch').onclick=()=>{
  $('batchForm').reset();switchBatch();$('batchComposer').showModal();
};
$('dismissBatch').onclick=()=>$('batchComposer').close();
$('batchType').onchange=switchBatch;
$('frameSource').onchange=renderTargets;
$('batchForm').oninput=showPlan;
$('batchForm').onsubmit=e=>{
  e.preventDefault();
  try{
    const {args,summary,review}=plan();
    confirmFleet(args,'确认派发 · '+summary,review);
  }catch(error){text('batchSummary',error.message);}
};


let managing=false,agentEpoch=0;
function switchAgentTab(saved){
  $('agentForm').hidden=saved;
  $('savedAgents').hidden=!saved;
  $('newAgentTab').setAttribute('aria-pressed',String(!saved));
  $('savedAgentTab').setAttribute('aria-pressed',String(saved));
  $('agentManager').scrollTop=0;
  text('agentNotice','');
}
$('newAgentTab').onclick=()=>switchAgentTab(false);
$('savedAgentTab').onclick=()=>{switchAgentTab(true);void manageAgents({op:'agents'});};
function updateAgentForm(){
  const count=selected('agentSessions').length;
  $('createAgent').disabled=managing||!count||!$('agentName').value.trim();
  text('agentCount','已选 '+count+' 个会话');
  text('agentScope',$('agentMode').value==='operate'?'允许在所选会话的授权范围内写文件、操作应用和浏览器、传输与调度。设备原有确认策略仍然有效。':
    '只读可查看授权目录与文件、应用界面和网页内容，不能提交任务或修改数据。');
}
function renderAgents(agents){
  const list=$('agentList');
  list.replaceChildren();text('savedAgentTab','有效配置（'+agents.length+'）');
  if(!agents.length)list.append(el('li','暂无有效配置。'));
  for(const agent of agents){
    const item=el('li',''),detail=el('div',''),buttons=el('div','');
    const names=agent.sessions.map(id=>online(id)?deviceLabel(online(id)):slotLabel(id)+' 已结束');
    detail.append(el('strong',agent.name+' · '+(agent.mode==='read'?'只读':'可操作')),
      el('small',names.join('、')),el('small',new Date(agent.expires).toLocaleString()+' 到期'));
    buttons.className='toolbar';
    for(const [place,label] of [['local','复制本机 SSH'],['host','复制主机直连']]){
      const copy=el('button',label);
      copy.disabled=!agent.sessions.some(online);
      copy.onclick=()=>manageAgents({op:'agentConfig',id:agent.id,place});
      buttons.append(copy);
    }
    const revoke=el('button','撤销');
    revoke.onclick=()=>{
      const confirm=el('button','确认撤销'),back=el('button','返回');
      const restore=Array.from(buttons.children);
      back.onclick=()=>buttons.replaceChildren(...restore);
      confirm.onclick=()=>manageAgents({op:'revokeAgent',id:agent.id});
      buttons.replaceChildren(back,confirm);back.focus();
      text('agentNotice','撤销后新调用将被拒绝。已派发的任务需在队列中另行取消。');
    };
    buttons.append(revoke);item.append(detail,buttons);list.append(item);
  }
}
async function manageAgents(args){
  if(managing||!$('agentManager').open)return;
  const token=agentEpoch;
  const request=async data=>{
    const reply=await api.request('fleet',data);
    if(token!==agentEpoch||!$('agentManager').open)throw Error('已关闭。');
    if(reply.error||!reply.fleet)throw Error(reply.error||'无法读取 Agent 配置。');
    return reply.fleet;
  };
  managing=true;
  $('newAgentTab').disabled=$('savedAgentTab').disabled=$('agentForm').inert=$('agentList').inert=$('reloadAgents').disabled=true;
  text('agentNotice','正在连接主机…');
  try{
    const result=await request(args);
    if(args.op==='agentConfig'){
      text('agentNotice','已复制'+(args.place==='local'?'本机 SSH':'主机直连')+' 配置，请粘贴到可信 Agent 的 MCP 设置。');
      return;
    }
    if(args.op==='createAgent'){$('agentForm').reset();switchAgentTab(true);}
    const list=args.op==='agents'?result:await request({op:'agents'});
    if(args.op==='createAgent')list.agents.sort((a,b)=>Number(b.id===result.id)-Number(a.id===result.id));
    renderAgents(list.agents);
    text('agentNotice',args.op==='createAgent'?'配置已创建。请在下方选择 Agent 所在的电脑并复制配置。':
      args.op==='revokeAgent'?'已撤销。此配置无法继续调用设备。':'');
    if(args.op==='createAgent')$('agentManager').scrollTop=0;
  }catch(e){if(token===agentEpoch)text('agentNotice',e.message);}
  finally{
    if(token===agentEpoch){
      managing=false;
      $('newAgentTab').disabled=$('savedAgentTab').disabled=$('agentForm').inert=$('agentList').inert=$('reloadAgents').disabled=false;
      updateAgentForm();
    }
  }
}
$('openAgents').onclick=()=>{
  $('agentForm').reset();$('agentList').replaceChildren();$('agentSessions').replaceChildren();
  for(const d of snapshot.devices.filter(d=>d.agentProtocol===1)){
    const {row}=pick(d,describeDevice(d));
    $('agentSessions').append(row);
  }
  if(!$('agentSessions').childElementCount)$('agentSessions').append(el('p','请重新启动共享以使用支持 Agent 配置的会话。'));
  switchAgentTab(!$('agentSessions').querySelector('input'));updateAgentForm();
  $('agentManager').showModal();
  void manageAgents({op:'agents'});
};
$('reloadAgents').onclick=()=>manageAgents({op:'agents'});
$('closeAgents').onclick=()=>$('agentManager').close();
$('agentManager').onclose=()=>{
  agentEpoch++;managing=false;
  $('agentList').replaceChildren();$('agentSessions').replaceChildren();
  text('savedAgentTab','有效配置');
  clearTimeout(refreshTimer);if(fleetOpen)refreshTimer=setTimeout(()=>refreshPanel(),500);
};
$('agentForm').oninput=updateAgentForm;
$('agentForm').onsubmit=e=>{
  e.preventDefault();
  const name=$('agentName').value.trim();
  if(!/^[\p{L}\p{N} _.-]{1,32}$/u.test(name))return text('agentNotice','请用中英文、数字、空格、点、下划线或短横线命名。');
  void manageAgents({op:'createAgent',name,mode:$('agentMode').value,
    hours:+$('agentHours').value,sessions:selected('agentSessions')});
};
