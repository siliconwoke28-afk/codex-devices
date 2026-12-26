import {app,BrowserWindow,Menu,Tray,nativeImage,ipcMain,dialog,shell,clipboard,powerMonitor,session} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {inboxPrompt} from './agent-worker.mjs';
import {localCli,acpAgent} from './acp.mjs';
import {workBuddy} from './workbuddy.mjs';
import {diagnostic} from './agent-worker.mjs';
import {grantLocal,checkRoot} from '../desktop/files.mjs';
import {fleetConnection,agentSshEntry} from './fleet.mjs';
import {Devices} from './model.mjs';
import {browserLink} from './link.mjs';
import {validateTarget} from '../desktop/tunnel.mjs';

const root=import.meta.dirname;
let fleet,connectedHost;
function closeFleet(){
  fleet?.close();
  fleet=connectedHost=undefined;
}
const selected=new Map();
const titles={trae:'TRAE CLI',dsh:'DeepSeek Harness',workbuddy:'WorkBuddy 本地助理'};
async function prepareAgent({provider,manual}){
  if(!['trae','dsh'].includes(provider)||model.workers[provider]||model.locked||model.sleeping)throw Error('请先停止此接单端。');
  const name=provider==='trae'?'traecli':'dsh';
  picking=true;
  try{
    let file;
    if(manual){
      const opt={title:'选择本机安装的 '+name,properties:['openFile','showHiddenFiles','noResolveAliases']};
      if(!mac)opt.filters=[{name,extensions:['exe','cmd']}];
      const result=await dialog.showOpenDialog(win,opt);
      if(result.canceled)return;
      file=result.filePaths[0];
    }
    let cli;
    try{cli=localCli(provider,file);}catch(e){
      if(e.message==='CLI_MISSING'&&provider==='trae')
        throw Error('未找到可执行的 traecli。安装并登录 TRAE CLI 后重试，或直接使用桌面对话。 [CLI_MISSING]');
      throw Error(diagnostic(e));
    }
    const result=await dialog.showOpenDialog(win,{title:'为 '+titles[provider]+' 选择可信项目',properties:['openDirectory','showHiddenFiles']});
    if(result.canceled||model.locked||model.sleeping)return;
    const folder=grantLocal(result.filePaths[0],'folder');
    selected.set(provider,{cli,folder});
    return {file:cli.file,cwd:folder.root};
  }finally{picking=false;}
}
async function startAgent(data){
  const {provider,hours,name,auto=false}=data;
  if(!Object.hasOwn(titles,provider)||model.workers[provider]||model.sleeping||model.locked||!model.settings.target||
    ![1,24,168].includes(hours)||typeof auto!=='boolean')throw Error('请核对连接和接单设置。');
  const host=model.settings.target;
  let label=titles[provider],agent;
  if(provider==='workbuddy'){
    try{agent=workBuddy({token:data.token});}catch(e){throw Error(diagnostic(e));}
  }else{
    const choice=selected.get(provider);
    if(!choice)throw Error('请先选择本机命令和可信项目。');
    const {cli,folder}=choice;
    checkRoot(folder);
    label+='\n'+cli.file+'\n'+folder.root;
    agent=acpAgent({cli,cwd:folder.root,verify:()=>checkRoot(folder)});
  }
  picking=true;
  try{
    const {response}=await dialog.showMessageBox(win,{type:'question',message:'允许这台主机派发任务？',
      detail:host+' · '+hours+' 小时\n'+label+'\n\n'+
        (provider==='workbuddy'?'使用此账号的本地助理，可能与其他对话共享上下文。无法指定电脑，也无法撤回已投递的消息。':
          '将新建独立 CLI 会话。所选项目是工作目录，程序自身权限、配置和工具仍然生效。')+
        '\n任务可能修改文件、访问网络并消耗模型额度。'+(auto?'本次开启期间将自动接收任务。':'每条任务都需在本机确认。'),
      buttons:['取消',auto?'开启自动接单':'开启逐条确认'],defaultId:0,cancelId:0});
    if(response!==1||host!==model.settings.target||model.sleeping||model.locked){agent.stop();return;}
    model.startAgent({provider,name,hours,label,agent,auto});
  }finally{picking=false;}
}
async function manage(data){
  if(data?.op==='leave'){closeFleet();return;}
  if(model.sleeping||model.locked||!model.settings.target)throw Error('请先解锁电脑并配置服务器。');
  const host=model.host();
  const key=JSON.stringify(host);
  if(key!==connectedHost||!fleet||fleet.closed){
    closeFleet();
    fleet=fleetConnection(host);
    connectedHost=key;
  }
  if(data?.op==='inboxConfig'){
    const {entry}=await fleet.request({op:'inboxConfig',channel:data.channel});
    if(key!==connectedHost||model.locked||model.sleeping)throw Error('请刷新通道列表。');
    const server=data.place==='host'?entry:agentSshEntry(host,data.channel,true);
    clipboard.writeText(JSON.stringify({mcpServers:{['devices_inbox_'+data.channel.slice(0,8)]:server}},null,2));
    return {copied:true};
  }
  if(data?.op==='agentConfig'){
    const {entry}=await fleet.request({op:'agentConfig',id:data.id});
    if(key!==connectedHost||model.locked||model.sleeping)throw Error('请刷新设备列表。');
    const server=data.place==='host'?entry:agentSshEntry(host,data.id);
    clipboard.writeText(JSON.stringify({mcpServers:{codex_devices:server}},null,2));
    return {copied:true};
  }
  return fleet.request(data);
}
const ui=pathToFileURL(path.join(root,'index.html')).href;
const mac=process.platform==='darwin';
let win,tray,model,picking=false,quitting=false;
const storage=path.join(app.getPath('userData'),'standalone');
const profile=path.join(storage,'server');
function loadProfile(dir) {
  const {target,relay}=JSON.parse(fs.readFileSync(path.join(dir,'desktop.json'),'utf8'));
  validateTarget(target,relay);
  const pub=fs.readFileSync(path.join(dir,'host.pub'),'utf8').trim();
  if(!relay||!/^codex-devices ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/.test(pub))throw Error('主机身份文件不完整。');
  return {target,relay,pub};
}
function installProfile(dir) {
  const {target,relay,pub}=loadProfile(dir);
  fs.mkdirSync(profile,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(profile,'host.pub'),pub+'\n',{mode:0o600});
  fs.writeFileSync(path.join(profile,'desktop.json'),JSON.stringify({target,relay}),{mode:0o600});
  return {target,relay,dir:profile};
}
function show(){
  if(!win||win.isDestroyed()||quitting)return;
  if(win.isMinimized())win.restore();
  win.show();
  win.focus();
}
function update(){
  if(!win||win.isDestroyed()||quitting)return;
  const s=model.state();
  win.webContents.send('state',s);
  const any=s.workers.some(w=>w.phase!=='error')||s.desktop.phase!=='idle'||s.browser.phase!=='idle';
  const title=s.review?'等待确认':any?'连接已开启':'未共享';
  tray.setToolTip('Codex Devices · '+title);
  if(mac)tray.setTitle(s.review?' !':any?' ●':'');
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'Codex Devices · '+title,enabled:false},
    {label:'显示控制窗口',click:show},
    {label:'停止全部共享',enabled:any,click:()=>model.stopAll()},
    {type:'separator'},{label:'退出 Codex Devices',click:()=>app.quit()}
  ]));
}
async function pick(kind) {
  if(picking)return;
  picking=true;
  try {
    const folder=kind==='folder',config=kind==='config';
    const result=await dialog.showOpenDialog(win,{
      title:config?'选择配套的 desktop.json':folder?'选择要共享的文件夹':kind==='blender'?'选择 Blender 渲染程序':'选择允许操作的应用',
      defaultPath:config?app.getPath('downloads'):folder?app.getPath('documents'):mac?'/Applications':undefined,
      properties:folder?['openDirectory']:['openFile'],
      filters:folder?[]:[{name:config?'连接配置':'应用程序',extensions:[config?'json':mac?'app':'exe']}]
    });
    if(result.canceled||!result.filePaths.length)return;
    const selected=result.filePaths[0];
    if(config) {
      if(model.ongoing())throw Error('请先停止共享。');
      if(path.basename(selected)!=='desktop.json')throw Error('请选择管理员提供的 desktop.json。');
      const dir=path.dirname(selected);
      const {target}=loadProfile(dir);
      const {response}=await dialog.showMessageBox(win,{type:'question',message:'使用这台服务器？',detail:target,
        buttons:['取消','导入配置'],defaultId:0,cancelId:0});
      if(response===1&&!model.ongoing()) {
        model.replaceHost(installProfile(dir));
        model.desktop= {phase:'idle',message:''};
        update();
      }
    } else model.edit('add',{kind,root:selected});
  } finally {picking=false;}
}
async function handle(op,data){
  if(op==='state')return model.state();
  if(['settings','stopAll','pick'].includes(op))closeFleet();
  if(!mac&&op==='engine'&&data==='ego')throw Error('当前 ego(lite) 适配器仅支持 macOS。');
  if(op==='answer')model.answer(data.id,data.yes===true,data.always===true);
  else if(op==='stopAll')model.stopAll();
  else if(op==='stopAgent')model.stopAgent(data);
  else if(op==='stop'&&['desktop','browser'].includes(data))model.stop(data);
  else if(picking||model.pending)throw Error('请先完成当前选择或确认。');
  else if(op==='startAgent')await startAgent(data);
  else if(op==='pick'&&['app','blender','folder','config'].includes(data))await pick(data);
  else if(op==='settings')model.configure(data);
  else if(op==='engine'||op==='profile')model.selectBrowser(op,data);
  else if(op==='egoAccess')model.setEgoAccess(data);
  else if(op==='scan')void model.scan();
  else if(op==='cancelScan')model.detection?.abort();
  else if(op==='scope')model.choose(data);
  else if(op==='forget')model.forget();
  else if(op==='trust')model.trust(data.id,data.enabled);
  else if(op==='toggle'||op==='remove')model.edit(op,{id:data});
  else if(op==='start'&&['desktop','browser'].includes(data)) {
    if(model.jobs[data])return model.state();
    if(!model.settings.target)throw Error('请先导入连接配置或填写 SSH 地址。');
    void model.start(data).catch(e=>{model[data]={phase:'idle',message:e.message};update();});
  }else if(op==='copyPrompt'&&!model.locked&&!model.sleeping)clipboard.writeText(inboxPrompt);
  else if(op==='copy'&&model.browser.code)clipboard.writeText(model.browser.code);
  else if(op==='extension') {
    const dir=app.isPackaged?path.join(process.resourcesPath,'extension'):path.resolve(root,'../extension');
    if(await shell.openPath(dir))throw Error('打开扩展目录失败，请从项目中选择 extension 文件夹。');
  }else throw Error('操作已过期，请重试。');
  return model.state();
}
function start() {
  fs.mkdirSync(storage,{recursive:true,mode:0o700});
  let config,problem=false;
  try {
    if(fs.existsSync(path.join(profile,'desktop.json'))) config={...loadProfile(profile),dir:profile};
  } catch {problem=true;}
  model=new Devices({config,file:path.join(storage,'choices.json'),update,open:show,
    link:browserLink(storage,mac?undefined:url=>shell.openExternal(url))});
  if(!mac)model.engine='chrome';
  if(problem)model.desktop.message='连接配置不可用，请重新导入可信配置。';
  const icon=nativeImage.createFromPath(path.join(root,mac?'menuTemplate.png':'icon.png')).resize({width:mac?18:24});
  if(mac)icon.setTemplateImage(true);
  tray=new Tray(icon);
  if(!mac)tray.on('click',show);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'Codex Devices',submenu:[{label:'显示控制窗口',click:show},{label:'停止全部共享',click:()=>model.stopAll()},
      {type:'separator'},{label:'退出',accelerator:'CmdOrCtrl+Q',click:()=>app.quit()}]},
    {label:'编辑',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]},
    {label:'窗口',submenu:[{role:'minimize'},{role:'close'}]}
  ]));
  session.defaultSession.setPermissionRequestHandler((_wc,_p,reply)=>reply(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  win=new BrowserWindow({width:800,height:730,minWidth:600,minHeight:580,show:false,
    backgroundColor:'#f4f7f6',title:'Codex Devices',autoHideMenuBar:true,
    webPreferences:{preload:path.join(root,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,
      devTools:!app.isPackaged,backgroundThrottling:false}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.on('render-process-gone',()=>{model.stopAll();app.quit();});
  win.on('unresponsive',()=>model.stopAll('控制窗口未响应，已停止共享。'));
  win.on('close',event=>{
    if(quitting)return;
    event.preventDefault();
    closeFleet();
    model.power('close');
    win.hide();
  });
  for(const event of ['suspend','resume','lock-screen','unlock-screen'])powerMonitor.on(event,()=>{closeFleet();model.power(event);update();});
  ipcMain.handle('devices',async(e,op,data)=>{
    if(e.sender!==win.webContents || e.senderFrame!==win.webContents.mainFrame || e.senderFrame.url!==ui)return;
    try{
      if(op==='fleet')return {fleet:await manage(data)};
      if(op==='inboxPrompt')return {prompt:inboxPrompt};
      if(op==='traeHelp'&&!model.locked&&!model.sleeping){
        await shell.openExternal('https://docs.trae.cn/cli_get-started-with-trae-cli');
        return {opened:true};
      }
      if(op==='prepareAgent'){
        if(picking||model.pending)throw Error('请先完成当前选择或确认。');
        return {selection:await prepareAgent(data)};
      }
      return {state:await handle(op,data)};
    }
    catch(error) {
      const text=/[\u4e00-\u9fff]/.test(error.message)&&!error.code?error.message:'项目或配置不可用，请检查路径、权限或重新选择。';
      return {state:model.state(),error:text};
    }
  });
  win.once('ready-to-show',show);
  win.loadURL(ui);
  update();
}
if(!app.requestSingleInstanceLock())app.quit();
else {
  app.setName('Codex Devices');
  app.on('second-instance',show);
  app.on('activate',show);
  app.on('before-quit',()=>{quitting=true;closeFleet();model?.stopAll();tray?.destroy();});
  app.whenReady().then(start).catch(e=>{dialog.showErrorBox('Codex Devices',e.message);app.quit();});
}
