(()=>{
  const names={trae:'TRAE',workbuddy:'WorkBuddy',dsh:'DSH'};
  const modes={acp:'CLI · ACP',openapi:'本地助理',mcp:'MCP 收件箱'};
  const phases={queued:'待领取',running:'执行中',cancelled:'已取消',expired:'超时',done:'已回复',failed:'未完成'};
  const open=id=>{if(!$(id).open)$(id).showModal();};
  const close=id=>{if($(id).open)$(id).close();};
  const time=n=>new Date(n).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const target=c=>c.name+' · '+names[c.provider]+' · '+modes[c.mode]+' · '+c.id.slice(0,8);
  const isActive=m=>m.phase==='queued'||m.phase==='running';
  const button=(text,click,theme='')=>{
    const b=el('button',text);b.onclick=click;b.className=theme;
    return b;
  };
  const row=(title,detail,...children)=>{
    const li=el('li',''),info=el('div',''),buttons=el('div','');
    buttons.className='channelActions';
    info.append(el('strong',title),el('small',detail));li.append(info);
    if(children.length){buttons.append(...children);li.append(buttons);}
    return li;
  };
  let channels=[],messages=[],provider='trae',selected,activeMessage,refresh,busy=false,version=0,accept;
  let selectedPath=false,readerId,workerKey,sentKey;
  const get=id=>channels.find(c=>c.id===id);
  const jobs=()=>state?.workers||[];
  const local=c=>jobs().find(w=>w.id===c.id);
  const dialogs=['mailSetup','channelEditor','messageReader','messageComposer','channelConfirm'];
  function dismiss(){
    for(const id of dialogs)close(id);
    $('buddyToken').value='';
    $('messageText').value='';
    text('readerPrompt','');text('readerAnswer','');
    activeMessage=readerId=selected=accept=undefined;
  }
  function reset(){
    version++;clearTimeout(refresh);
    dismiss();channels=[];messages=[];busy=false;workerKey=undefined;
    $('channelList').replaceChildren();$('messageList').replaceChildren();
    $('collaboration').inert=false;$('channelApply').disabled=$('sendMessage').disabled=false;
    text('channelCount','');text('chatStatus','请先连接主机。');
    void api.request('fleet',{op:'leave'});
  }
  async function request(data){
    const response=await api.request('fleet',data);
    if(!response?.fleet)throw Error(response?.error||'连接中断。请刷新并核对任务。');
    return response.fleet;
  }
  function schedule(){
    clearTimeout(refresh);
    if(chatOpen&&!document.hidden&&!state?.suspended&&state?.settings.target)
      refresh=setTimeout(()=>void sync(),$('messageReader').open?2600:7000);
  }
  async function exchange(action,issue='chatStatus'){
    if(busy||!chatOpen||state.suspended)return;
    const epoch=version;
    busy=true;clearTimeout(refresh);
    $('collaboration').inert=true;
    for(const id of ['channelApply','sendMessage','readerRefresh','channelYes','copyInbox','copyHostInbox'])$(id).disabled=true;
    try{await action(()=>epoch===version&&chatOpen&&!state.suspended);}
    catch(e){
      if(epoch===version)text($(issue).closest('dialog')?.open?issue:'chatStatus',e.message);
    }finally{
      if(epoch===version){
        busy=false;$('collaboration').inert=false;
        for(const id of ['sendMessage','readerRefresh','channelYes','copyInbox','copyHostInbox'])$(id).disabled=false;
        check();schedule();
      }
    }
  }
  function workers(s){
    const items=s.workers||[],key=JSON.stringify(items);
    if(workerKey===key)return;
    workerKey=key;
    $('localAgents').hidden=!items.length;
    const box=$('workerList');box.replaceChildren();
    for(const w of items){
      const b=button(w.phase==='error'?'关闭':'停止',()=>void send('stopAgent',w.provider));
      const li=row(names[w.provider]+' · '+(w.auto?'自动接单':'逐条确认'),w.note,b);
      li.querySelector('strong').title=w.label;
      li.querySelector('small').className=w.phase==='error'?'offline':'online';
      box.append(li);
    }
  }
  function draw(data){
    ({channels,messages}=data);
    const list=$('channelList'),history=$('messageList');
    list.replaceChildren();history.replaceChildren();
    text('channelCount',channels.length+' 个通道');
    if(!channels.length){
      const empty=row('还没有接单端','在本机运行独立会话，或给已有的桌面对话添加收件箱。',button('开始设置',edit));
      empty.className='newChannel';list.append(empty);
    }
    for(const c of channels){
      const actions=[];
      if(c.mode==='mcp')actions.push(button('配置',()=>void setupInbox(c)));
      if(c.online||c.mode==='mcp')actions.push(button('发任务',()=>compose(c)));
      actions.push(button('移除',()=>confirm('移除这个通道？',target(c)+' 的任务、回复和配置将一起删除。已交给 Agent 的操作可能继续执行。',async live=>{
        await request({op:'removeChannel',channel:c.id});
        if(!live())return;
        if(local(c))await send('stopAgent',c.provider);
        await load(live,'已移除通道。');
      }),'plain'));
      const status=c.mode==='mcp'?(c.online?'近期取件':'等待取件'):(c.online?'在线':'已停止');
      const li=row(c.name,status+' · '+names[c.provider]+' · '+modes[c.mode]+' · '+time(c.expires)+' 到期',...actions);
      li.querySelector('small').className=c.online?'online':'';
      li.title=target(c);list.append(li);
    }
    if(!messages.length)history.append(row('暂无任务','添加接单端后，可从这里或在 Codex 会话里发任务。'));
    for(const m of messages){
      const c=get(m.channel);if(!c)continue;
      const badge=el('span',phases[m.phase]);badge.className='progressDot';badge.dataset.phase=m.phase;
      history.append(row(c.name+' · '+m.id.slice(0,8),names[c.provider]+' · '+time(m.created)+(m.replyTo?' · 继续对话':''),
        badge,button('查看',()=>read(m.id))));
    }
  }
  async function load(live,note){
    const data=await request({op:'channels'});
    if(!live())return;
    draw(data);
    text('chatStatus',note||'从 Codex 派发任务，或在这里选择通道发送。每个通道单独排队。');
  }
  async function sync(){
    if(!chatOpen||busy||document.hidden||state.suspended||!state.settings.target)return;
    if($('messageReader').open&&readerId&&(!activeMessage||isActive(activeMessage)))return read(readerId);
    if(document.querySelector('dialog[open]')){schedule();return;}
    await exchange(load);
  }
  function confirm(title,note,action){
    text('channelQuestion',title);text('channelDetail',note);
    accept=action;open('channelConfirm');$('channelNo').focus();
  }
  $('channelNo').onclick=()=>close('channelConfirm');
  $('channelYes').onclick=()=>{
    const action=accept;
    close('channelConfirm');
    if(action)void exchange(action);
  };
  function check(){
    const mode=$('channelMode').value;
    $('channelApply').disabled=busy||mode==='acp'&&!selectedPath||mode==='openapi'&&!$('buddyToken').value.trim()||
      mode!=='mcp'&&jobs().some(w=>w.provider===provider);
  }
  function setMode(){
    const mode=$('channelMode').value,inbox=mode==='mcp';
    $('traeHelp').hidden=true;
    $('agentFolder').hidden=mode!=='acp';$('buddyAuth').hidden=mode!=='openapi';$('autoRow').hidden=inbox;
    $('autoAccept').checked=false;$('buddyToken').value='';
    text('modeHelp',inbox?'把配置导入 '+(provider==='trae'?'TraeWork':names[provider])+'，在目标对话里调用收件工具。需要对方主动取件。':
      mode==='acp'?'使用已登录的 '+(provider==='trae'?'traecli':'dsh')+' 新建独立会话。接单程序在本机运行，支持接续上次回复。':
      '通过 WorkBuddy 官方接口发送给账号的在线助理。无法指定电脑，建议使用独立对话。');
    text('agentSafety',inbox?'只提供领取任务、检查状态和回复三个工具。无需开启文件夹共享。':
      '默认逐条确认。任务可能修改文件并消耗模型额度。停止接单后不再派发，已发生的操作无法撤销。');
    text('channelApply',inbox?'创建收件箱':'开启 '+names[provider]+' 接单');
    text('channelError',!inbox&&jobs().some(w=>w.provider===provider)?'请先停止此程序的本机接单。':'');
    check();
  }
  function choose(id){
    provider=id;selectedPath=false;
    text('workspaceChoice','尚未选择项目');
    for(const button of document.querySelectorAll('[data-service]'))button.setAttribute('aria-pressed',String(button.dataset.service===id));
    const mode=$('channelMode'),buddy=id==='workbuddy';
    mode.replaceChildren(new Option(buddy?'官方本地助理 · OpenAPI':'独立会话 · ACP',buddy?'openapi':'acp'),
      new Option('桌面对话 · MCP 收件箱','mcp'));
    if(buddy||jobs().some(w=>w.provider===id))mode.value='mcp';
    $('channelName').value=(names[id]+' '+state.settings.name).slice(0,32);
    setMode();
  }
  function edit(){
    if(!state.settings.target||state.suspended){text('chatStatus','请解锁并在设置中配置服务器。');return;}
    $('channelHours').value='1';choose('trae');open('channelEditor');
  }
  async function select(manual){
    const service=provider;
    text('channelError','');
    const r=await api.request('prepareAgent',{provider,manual});
    if(!$('channelEditor').open||service!==provider||$('channelMode').value!=='acp')return;
    if(r.error){
      selectedPath=false;check();
      const help=service==='trae'&&/\[CLI_(MISSING|SELECTION)\]/.test(r.error);
      $('traeHelp').hidden=!help;
      text('workspaceChoice',help&&api.supportsEgo?'手动选择时按 ⌘⇧G，输入 ~/.local/bin/traecli':'尚未选择项目');
      text('channelError',r.error);
      return;
    }
    if(r.selection){
      $('traeHelp').hidden=true;
      $('autoAccept').checked=false;
      text('workspaceChoice',r.selection.file+'\n'+r.selection.cwd);
      selectedPath=true;check();
    }
  }
  for(const b of document.querySelectorAll('[data-service]'))b.onclick=()=>choose(b.dataset.service);
  $('pickCommand').onclick=()=>select(true);
  $('traeInbox').onclick=()=>{$('channelMode').value='mcp';setMode();};
  $('traeInstall').onclick=async()=>{
    const result=await api.request('traeHelp');
    if(!result?.opened)text('channelError','请在浏览器打开 https://docs.trae.cn/cli_get-started-with-trae-cli');
  };
  $('pickWorkspace').onclick=()=>select(false);
  $('addChannel').onclick=edit;
  $('channelMode').onchange=setMode;
  $('buddyToken').oninput=check;
  $('channelBack').onclick=()=>close('channelEditor');
  $('channelEditor').onclose=()=>{$('buddyToken').value='';};
  $('channelForm').onsubmit=e=>{
    e.preventDefault();
    const data={provider,name:$('channelName').value.trim(),hours:Number($('channelHours').value)};
    if(!data.name){text('channelError','请填写通道名称。');return;}
    const mode=$('channelMode').value;
    void exchange(async live=>{
      if(mode==='mcp'){
        const c=await request({op:'createInbox',...data});
        if(!live())return;
        const show=$('channelEditor').open;
        close('channelEditor');
        if(show)void setupInbox(c);
        await load(live,'收件箱已创建。请在目标 Agent 添加 MCP 配置。');
      }else{
        const token=$('buddyToken').value.trim();$('buddyToken').value='';
        const r=await api.request('startAgent',{...data,token,auto:$('autoAccept').checked});
        if(!live())return;
        if(r?.error)throw Error(r.error);
        if(r?.state)render(r.state);
        if(r?.state?.workers?.some(w=>w.provider===data.provider))close('channelEditor');
      }
    },'channelError');
  };
  async function setupInbox(c){
    selected=c;text('mailTarget',target(c));text('mailNotice','');
    text('takePrompt','');
    open('mailSetup');
    const r=await api.request('inboxPrompt');
    if(selected===c)text('takePrompt',r?.prompt||'调用 agent_receive，使用 agent_check 检查任务，用 agent_reply 回复。');
  }
  function copy(place){
    const channel=selected.id;
    void exchange(async live=>{
      await request({op:'inboxConfig',place,channel});
      if(live())text('mailNotice',place==='host'?'已复制主机直连配置。':'已复制本机 SSH 配置。');
    },'mailNotice');
  }
  $('copyInbox').onclick=()=>copy('local');
  $('copyHostInbox').onclick=()=>copy('host');
  $('mailClose').onclick=()=>{close('mailSetup');void sync();};
  $('copyPrompt').onclick=async()=>{if(await send('copyPrompt'))text('mailNotice','已复制收件提示词。');};
  function compose(c,replyTo){
    selected=c;activeMessage=replyTo;sentKey=crypto.randomUUID();
    text('messageTitle',replyTo?'继续对话':'发送任务');
    text('messageTarget',target(c));
    text('deliveryHint',c.mode==='mcp'?'任务将排队等待对方领取，桌面对话不会自动唤醒。':
      c.mode==='openapi'?'发送给该账号的 WorkBuddy 本地助理。已投递的消息无法撤回。':
      replyTo?'接续任务 '+replyTo.id.slice(0,8)+' 的上下文。':'将在对方已选项目中新建一个独立会话。');
    text('messageError','');$('messageText').value='';open('messageComposer');$('messageText').focus();
  }
  $('messageBack').onclick=()=>close('messageComposer');
  $('messageForm').onsubmit=e=>{
    e.preventDefault();
    const prompt=$('messageText').value;
    if(!prompt.trim()){text('messageError','请填写任务内容。');return;}
    const data={op:'sendMessage',channel:selected.id,prompt,requestId:sentKey};
    if(activeMessage)data.replyTo=activeMessage.id;
    void exchange(async live=>{
      const info=await request(data);
      if(!live())return;
      close('messageComposer');$('messageText').value='';
      await load(live,'已提交任务 '+info.id.slice(0,8)+'，可在下方查看进度。');
    },'messageError');
  };
  function read(id){
    if(busy)return;
    const first=!$('messageReader').open;
    if(first){
      text('readerInfo','正在读取…');text('readerPrompt','');text('readerAnswer','');
      $('readerNext').hidden=$('readerCancel').hidden=true;
      activeMessage=undefined;readerId=id;open('messageReader');
    }
    void exchange(async live=>{
      const msg=await request({op:'message',id});
      if(!live()||!$('messageReader').open||id!==readerId)return;
      activeMessage=msg;
      const c=get(msg.channel);
      text('readerInfo',(c?target(c):'未知通道')+' · '+phases[msg.phase]);
      text('readerPrompt',msg.prompt);
      text('readerAnswer',msg.result||(isActive(msg)?msg.progress||phases[msg.phase]:phases[msg.phase]));
      text('readerStatus','任务 '+id.slice(0,8)+' · 更新于 '+time(msg.updated));
      $('readerCancel').hidden=!isActive(msg);
      $('readerNext').hidden=!(msg.phase==='done'&&c?.mode==='acp'&&c.online&&messages.find(m=>m.channel===c.id)?.id===id);
    },'readerStatus');
  }
  $('readerRefresh').onclick=()=>read(readerId);
  $('readerClose').onclick=()=>close('messageReader');
  $('messageReader').onclose=()=>{readerId=undefined;if(chatOpen&&!$('messageComposer').open)void sync();};
  $('readerNext').onclick=()=>{
    const c=get(activeMessage.channel);
    close('messageReader');
    if(c)compose(c,activeMessage);
  };
  $('readerCancel').onclick=()=>{
    if(busy||!readerId)return;
    const id=readerId;
    confirm('取消这条任务？','已发出的消息、外部推理和执行过的操作可能继续保留。',async live=>{
      await request({op:'cancelMessage',id});
      if(!live())return;
      close('messageReader');await load(live,'已请求取消，请核对任务状态。');
    });
  };
  $('chatRefresh').onclick=()=>void sync();
  $('chatTab').onclick=()=>switchView('chat');
  window.chatReset=reset;
  window.chatDismiss=dismiss;
  window.chatState=s=>{
    workers(s);
    $('addChannel').disabled=$('chatRefresh').disabled=s.suspended||!s.settings.target;
    if(!chatOpen)return;
    if(s.suspended||!s.settings.target)text('chatStatus','请先解锁电脑并在设置中配置服务器。');
    else if(!refresh&&!busy)schedule();
  };
  window.chatShow=()=>{if(state.settings.target&&!state.suspended){text('chatStatus','正在连接主机…');void sync();}};
  document.addEventListener('visibilitychange',()=>{
    if(!chatOpen)return;
    if(document.hidden)reset();
    else window.chatShow();
  });
})();
