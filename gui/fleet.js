const stages={queued:'排队中',running:'执行中',done:'已完成',failed:'失败',cancelled:'已取消',cancelling:'取消中',
  transferring:'传输中',awaiting_renderer:'等待渲染授权',rendering:'渲染中',returning:'回传中',awaiting_output:'等待写入授权',publishing:'保存中'};
const jobNames={render:'Blender 渲染',copy:'文件传输',workflow:'操作序列'};
const finished=new Set(['done','failed','cancelled']);
let snapshot,refreshTimer,epoch=0,waiting=false,planned,filter='',notice='';
const slotLabel=id=>'#'+id.split('-')[0].replace(/^pc/,'');
const deviceLabel=d=>d.name+' · '+slotLabel(d.id);
function switchView(view){
  const wasChat=chatOpen;
  chatOpen=view==='chat';
  if(wasChat&&!chatOpen)window.chatReset?.();
  web=view==='web';
  fleetOpen=view==='fleet';
  render(state);
  document.querySelector('main').scrollTop=0;
  if(fleetOpen)refreshPanel();
  else if(!wasChat)leaveFleet();
  if(chatOpen&&!wasChat)window.chatShow?.();
}
function leaveFleet(){
  epoch++;waiting=false;$('fleet').inert=false;$('fleetNo').disabled=$('dismissJob').disabled=false;snapshot=undefined;
  filter=notice='';planned=undefined;
  for(const id of ['jobComposer','batchComposer','agentManager','jobResult'])if($(id).open)$(id).close();
  $('queueTools').hidden=$('dispatchNotice').hidden=true;
  if($('checkFleet').open)$('checkFleet').close();
  clearTimeout(refreshTimer);
  $('devices').replaceChildren();$('jobs').replaceChildren();
  $('openAgents').disabled=$('newBatch').disabled=$('newJob').disabled=true;
  for(const id of ['resultData','resultCaption','batchTargets','agentList','agentSessions','fleetDetails','jobFilter'])$(id).replaceChildren();
  $('refreshFleet').disabled=$('fleetYes').disabled=false;
  text('fleetCount','');
  text('fleetStatus','刷新后可查看同一主机上的共享设备。');
  void api.request('fleet',{op:'leave'});
}
function describeDevice(d){
  if(d.type!=='desktop')return (d.engine==='ego'?'ego(lite)':'Chrome')+' · '+
    (d.scope==='all'?'已授权网页':d.scope==='sites'?'指定网站':'单个标签页');
  return d.grants.map(g=>g.kind==='folder'?g.label+(g.write?'（读写）':'（只读）'):
    g.kind==='blender'?'Blender 渲染':g.label+'（应用）').join('、');
}
function confirmFleet(args,title,detail){
  planned=args;text('fleetQuestion',title);text('fleetDetails',detail);
  $('checkFleet').showModal();$('fleetNo').focus();
}
function displayFleet(data){
  snapshot=data;
  const {devices}=data;
  const jobs=filteredJobs(data);
  const active=data.jobs.filter(j=>!finished.has(j.phase)).length;
  text('fleetCount',devices.length+' 个会话');
  text('fleetStatus',active+' 项待处理 · '+new Date().toLocaleTimeString()+' 更新'+
    (devices.some(d=>d.incomplete)?' · 部分队列暂时不可用':'')+
    (data.management===1?'':' · 主机升级后可用批量派发与 Agent 接入'));
  $('dispatchNotice').hidden=!notice;
  text('noticeText',notice);
  $('devices').replaceChildren();$('jobs').replaceChildren();
  if(!devices.length)$('devices').append(el('li','暂无在线设备。请在需要使用的电脑上开启共享。'));
  if(!jobs.length)$('jobs').append(el('li',filter?'没有符合此条件的任务。':'暂无任务。可在这里传文件、渲染或批量派发。'));
  for(const d of devices){
    const li=el('li',''),info=el('div','');
    info.append(el('strong',deviceLabel(d)),el('small',describeDevice(d)));
    const count=(d.taskQueue?.pending||0)+(d.renderQueue?.pending||0);
    const stop=el('button','断开');
    stop.onclick=()=>confirmFleet({op:'disconnect',device:d.id},'断开这个会话？',deviceLabel(d)+' 的共享及其任务将停止。');
    stop.disabled=!d.taskQueue;
    li.append(icon(d.type==='desktop'?'desktop':'globe'),info,el('span',count?count+' 项待处理':d.taskQueue?'在线':'旧版'),stop);
    $('devices').append(li);
  }
  for(const j of jobs){
    const li=el('li',''),info=el('div','');
    const detail=j.frame?'第 '+j.frame+' 帧':j.total?j.completed+'/'+j.total+' 步':'';
    info.append(el('strong',jobNames[j.type]+' · '+j.name+(detail?' · '+detail:'')),
      el('small',[slotLabel(j.device),j.batch?'批次 '+j.batch.slice(0,8):j.id.slice(0,8),new Date(j.created).toLocaleTimeString()].join(' · ')));
    if(j.error){const reason=el('small',j.error);reason.className='fault';info.append(reason);}
    const mark=el('span',stages[j.phase]||j.phase);
    li.append(info,mark);
    if(data.management===1&&finished.has(j.phase)){
      const open=el('button','详情');
      open.onclick=()=>readResult(j);
      li.append(open);
    }
    if(!finished.has(j.phase)){
      const bar=el('progress','');bar.max=100;
      if(j.progress){bar.value=j.progress;mark.textContent+=' '+j.progress+'%';}
      info.append(bar);
      const cancel=el('button','取消');
      cancel.disabled=['publishing','cancelling'].includes(j.phase);
      cancel.onclick=()=>confirmFleet({op:'cancel',device:j.device,job:j.id,kind:j.kind},'取消此任务？',
        j.name+' · '+j.id.slice(0,8)+'。已执行的步骤会保留。');
      li.append(cancel);
    }
    $('jobs').append(li);
  }
  $('newJob').disabled=!devices.some(d=>d.grants?.some(g=>g.kind==='folder'));
  $('newBatch').disabled=data.management!==1||devices.filter(d=>d.batchProtocol===1).length<2;
  $('openAgents').disabled=data.management!==1;
}
async function refreshPanel(args={op:'overview'}){
  if(waiting||!fleetOpen||document.hidden)return false;
  clearTimeout(refreshTimer);
  if(state.suspended)return false;
  if(!state.settings.target){text('fleetStatus','请在右上角设置 SSH 主机，然后刷新。');return false;}
  const token=epoch;
  const mutation=args.op!=='overview';
  const composing=$('jobComposer').open;
  if(!mutation&&document.querySelector('dialog[open]')){
    refreshTimer=setTimeout(()=>refreshPanel(),3000);return false;
  }
  waiting=true;
  $('fleet').inert=true;$('fleetNo').disabled=$('dismissJob').disabled=true;
  $('refreshFleet').disabled=$('submitJob').disabled=$('fleetYes').disabled=true;
  if(!snapshot)text('fleetStatus','正在连接设备主机…');
  let ok=false;
  try{
    const reply=await api.request('fleet',args);
    if(epoch!==token)return false;
    if(reply.error||!reply.fleet)throw Error(reply.error||'无法读取设备状态。');
    if(!mutation)displayFleet(reply.fleet);
    else{
      $('jobComposer').close();$('checkFleet').close();$('batchComposer').close();
      if(['dispatch','frames'].includes(args.op)){
        const {accepted,unconfirmed,batch,jobs}=reply.fleet;
        const unresolved=jobs.filter(j=>j.error).map(j=>slotLabel(j.device)+(j.frame?' 第 '+j.frame+' 帧':'')).join('、');
        notice='已接收 '+accepted+' 项'+(batch?' · 批次 '+batch.slice(0,8):'')+
          (unconfirmed?' · '+unconfirmed+' 项未确认（'+unresolved+'）。请核对队列，避免重复提交。':'');
        if(batch&&accepted)filter='batch:'+batch;
      }else if(args.op==='cancelBatch')notice=reply.fleet.incomplete?'部分任务无法确认。请检查离线设备。':'已请求取消，已完成的操作和文件会保留。';
      if(notice){$('dispatchNotice').hidden=false;text('noticeText',notice);}
      text('fleetStatus','已发送请求，正在刷新…');
    }
    ok=true;
  }catch(e){
    if(epoch!==token)return false;
    if($('batchComposer').open){$('checkFleet').close();text('batchSummary',e.message);}
    else if(composing)text('jobIssue',e.message);
    else{$('checkFleet').close();text('fleetStatus',e.message);}
  }finally{
    if(epoch===token){
      waiting=false;$('fleet').inert=false;$('fleetNo').disabled=$('dismissJob').disabled=false;
      $('refreshFleet').disabled=$('submitJob').disabled=$('fleetYes').disabled=false;
      if(ok||snapshot)refreshTimer=setTimeout(()=>refreshPanel(),mutation?200:5000);
    }
  }
  return ok;
}
function folders(write){
  return snapshot.devices.flatMap(d=>d.grants?.filter(g=>g.kind==='folder'&&(!write||g.write)).map(g=>({d,g}))||[]);
}
function choices(select,items){
  select.replaceChildren(...items.map(({d,g})=>new Option(deviceLabel(d)+(g?' · '+g.label:''),d.id+'|'+(g?.id||''))));
}
function targets(){
  const render=$('jobType').value==='render',source=$('jobSource').value.split('|')[0];
  const list=render?snapshot.devices.filter(d=>d.renderQueue&&d.id!==source).map(d=>({d})):
    folders(true).filter(({d})=>d.id!==source&&d.fileProtocol===1);
  choices($('jobTarget'),list);
  $('frameLabel').hidden=!render;
  $('jobFrame').disabled=!render;
  $('jobInput').placeholder=render?'product.blend':'design/model.zip';
  $('jobOutput').placeholder=render?'preview.png':'model.zip';
  text('jobHelp',render?'只发送可信的已打包工程。PNG 会写回来源目录。':'只复制一个文件，目标文件夹必须可写。两端需升级到 1.0。');
  text('jobIssue',source&&list.length?'':'需要两个在线会话。请检查来源目录、目标权限及客户端版本。');
  $('submitJob').disabled=!source||!list.length;
}
function sources(){
  const render=$('jobType').value==='render';
  choices($('jobSource'),folders(render).filter(({d})=>render?d.renderProtocol===1:d.fileProtocol===1));
  targets();
}
$('refreshFleet').onclick=()=>refreshPanel();
$('newJob').onclick=()=>{
  if(!snapshot)return;
  $('jobForm').reset();sources();$('jobComposer').showModal();
};
$('jobType').onchange=sources;
$('jobSource').onchange=targets;
$('dismissJob').onclick=()=>$('jobComposer').close();
$('jobForm').onsubmit=event=>{
  event.preventDefault();
  const op=$('jobType').value;
  const [source,from]=$('jobSource').value.split('|'),[device,to]=$('jobTarget').value.split('|');
  const path=$('jobInput').value,output=$('jobOutput').value;
  if(!source||!device||device===source)return;
  if(op==='render'&&(!/\.blend$/i.test(path)||!/\.png$/i.test(output)))return text('jobIssue','渲染需要 .blend 工程和新的 .png 文件名。');
  const task=op==='copy'?{source,from,path,to,output}:{source,folder:from,scene:path,frame:Number($('jobFrame').value),output};
  void refreshPanel({op,device,task});
};
$('checkFleet').oncancel=e=>{if(waiting)e.preventDefault();};
$('jobComposer').oncancel=$('batchComposer').oncancel=$('checkFleet').oncancel;
$('fleetNo').onclick=()=>$('checkFleet').close();
$('fleetYes').onclick=()=>refreshPanel(planned);
document.addEventListener('visibilitychange',()=>{
  if(!fleetOpen)return;
  if(document.hidden)leaveFleet();
  else refreshPanel();
});

function filteredJobs({devices,jobs}){
  const picker=$('jobFilter'),batches=new Set(jobs.map(j=>j.batch).filter(Boolean));
  picker.replaceChildren(new Option('全部任务',''),new Option('待处理','active'),
    ...Array.from(batches,id=>new Option('批次 '+id.slice(0,8),'batch:'+id)),
    ...devices.map(d=>new Option(deviceLabel(d),d.id)));
  picker.value=filter;
  if(picker.selectedIndex<0){picker.value='';filter='';}
  $('queueTools').hidden=!jobs.length;
  const batch=filter.startsWith('batch:')?filter.slice(6):'';
  const shown=jobs.filter(j=>!filter||(batch?j.batch===batch:filter==='active'?!finished.has(j.phase):j.device===filter));
  const done=shown.filter(j=>j.phase==='done').length,failed=shown.filter(j=>j.phase==='failed').length;
  const missing=(batch?shown[0]?.batchSize:0)-shown.length;
  text('batchCount',done+'/'+shown.length+' 成功'+(failed?' · '+failed+' 失败':'')+(missing>0?' · '+missing+' 未确认':''));
  $('cancelBatch').hidden=!batch||!shown.some(j=>!finished.has(j.phase)&&!['publishing','cancelling'].includes(j.phase));
  $('cancelBatch').onclick=()=>confirmFleet({op:'cancelBatch',batch},'取消这批任务？',
    '批次 '+batch.slice(0,8)+' 的在线设备将停止剩余任务。已执行的步骤和已保存的文件会保留。');
  return shown;
}
$('jobFilter').onchange=()=>{filter=$('jobFilter').value;displayFleet(snapshot);$('jobFilter').focus();};
$('dismissNotice').onclick=()=>{notice='';$('dispatchNotice').hidden=true;};

async function readResult(j){
  if(waiting||!fleetOpen||state.suspended)return;
  const token=epoch;
  clearTimeout(refreshTimer);
  waiting=true;
  $('fleet').inert=true;
  text('resultCaption',j.name+' · '+jobNames[j.type]+' · '+stages[j.phase]);
  text('resultData','读取中…');
  $('jobResult').showModal();
  try{
    const reply=await api.request('fleet',{op:'result',device:j.device,job:j.id,kind:j.kind});
    if(epoch!==token||!$('jobResult').open)return;
    if(reply.error||!reply.fleet?.result)throw Error(reply.error||'结果已过期。');
    const r=reply.fleet.result;
    if(j.type==='workflow'&&r.result!==undefined){
      text('resultData',r.result?.truncated?'结果超过 128 KiB，未保存内容。':JSON.stringify(r.result,null,2));
    }else{
      const lines=[['错误',r.error],['工程',r.scene],['输出',r.output],['帧号',r.frame],
        ['输入',r.reused?'已校验并复用同批工程':undefined],['字节数',r.bytes],['SHA-256',r.sha256],['任务编号',r.id]];
      text('resultData',lines.filter(([,v])=>v!==undefined).map(([k,v])=>k+'  '+v).join('\n'));
    }
  }catch(e){if(epoch===token&&$('jobResult').open)text('resultData',e.message);}
  finally{
    if(epoch===token){
      waiting=false;$('fleet').inert=false;
      if(fleetOpen)refreshTimer=setTimeout(()=>refreshPanel(),3000);
    }
  }
}
$('closeResult').onclick=()=>$('jobResult').close();
$('jobResult').onclose=()=>{text('resultData','');text('resultCaption','');};
