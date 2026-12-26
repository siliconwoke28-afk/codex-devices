const stages={queued:'排队中',running:'执行中',done:'已完成',failed:'失败',cancelled:'已取消',cancelling:'取消中',
  transferring:'传输中',awaiting_renderer:'等待渲染授权',rendering:'渲染中',returning:'回传中',awaiting_output:'等待写入授权',publishing:'保存中'};
const jobNames={render:'Blender 渲染',copy:'文件传输',workflow:'操作序列'};
const finished=new Set(['done','failed','cancelled']);
let snapshot,refreshTimer,epoch=0,waiting=false,planned;
const slotLabel=id=>'#'+id.split('-')[0].replace(/^pc/,'');
const deviceLabel=d=>d.name+' · '+slotLabel(d.id);
function switchView(view){
  web=view==='web';
  fleetOpen=view==='fleet';
  render(state);
  document.querySelector('main').scrollTop=0;
  if(fleetOpen)refreshPanel();
  else leaveFleet();
}
function leaveFleet(){
  epoch++;waiting=false;snapshot=undefined;
  if($('jobComposer').open)$('jobComposer').close();
  if($('checkFleet').open)$('checkFleet').close();
  clearTimeout(refreshTimer);
  $('devices').replaceChildren();$('jobs').replaceChildren();
  $('newJob').disabled=true;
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
  const {devices,jobs}=data;
  const active=jobs.filter(j=>!finished.has(j.phase)).length;
  text('fleetCount',devices.length+' 个会话');
  text('fleetStatus',active+' 项待处理 · '+new Date().toLocaleTimeString()+' 更新'+
    (devices.some(d=>d.incomplete)?' · 部分队列暂时不可用':''));
  $('devices').replaceChildren();$('jobs').replaceChildren();
  if(!devices.length)$('devices').append(el('li','暂无在线设备。请在需要使用的电脑上开启共享。'));
  if(!jobs.length)$('jobs').append(el('li','暂无任务。可在这里传文件或渲染，也可以通过 MCP 提交操作。'));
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
    info.append(el('strong',jobNames[j.type]+' · '+j.name),el('small',slotLabel(j.device)+' · '+j.id.slice(0,8)+' · '+new Date(j.created).toLocaleTimeString()));
    if(j.error){const reason=el('small',j.error);reason.className='fault';info.append(reason);}
    const mark=el('span',stages[j.phase]||j.phase);
    li.append(info,mark);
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
}
async function refreshPanel(args={op:'overview'}){
  if(waiting||!fleetOpen||document.hidden)return false;
  clearTimeout(refreshTimer);
  if(!state.settings.target){text('fleetStatus','请在右上角设置 SSH 主机，然后刷新。');return false;}
  const token=epoch;
  const mutation=args.op!=='overview';
  const composing=$('jobComposer').open;
  if(!mutation&&(composing||$('checkFleet').open)){
    refreshTimer=setTimeout(()=>refreshPanel(),3000);return false;
  }
  waiting=true;
  $('refreshFleet').disabled=$('submitJob').disabled=$('fleetYes').disabled=true;
  if(!snapshot)text('fleetStatus','正在连接设备主机…');
  let ok=false;
  try{
    const reply=await api.request('fleet',args);
    if(epoch!==token)return false;
    if(reply.error||!reply.fleet)throw Error(reply.error||'无法读取设备状态。');
    if(!mutation)displayFleet(reply.fleet);
    else{
      $('jobComposer').close();$('checkFleet').close();
      text('fleetStatus','已发送请求，正在刷新…');
    }
    ok=true;
  }catch(e){
    if(epoch!==token)return false;
    if(composing)text('jobIssue',e.message);
    else{$('checkFleet').close();text('fleetStatus',e.message);}
  }finally{
    if(epoch===token){
      waiting=false;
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
$('fleetNo').onclick=()=>$('checkFleet').close();
$('fleetYes').onclick=()=>refreshPanel(planned);
document.addEventListener('visibilitychange',()=>{
  if(!fleetOpen)return;
  if(document.hidden)leaveFleet();
  else refreshPanel();
});
