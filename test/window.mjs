import {_electron as electron} from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'devices-window-'));
const desktop=path.resolve(import.meta.dirname,'../gui');
const executablePath=process.env.DEVICES_RUNTIME;
const packaged=!!process.env.DEVICES_PACKAGED;
const profile=path.join(dir,'profile');
const folder=path.join(dir,'设计项目');
fs.mkdirSync(folder);
let app;
async function boot(){
  app=await electron.launch({executablePath,args:[...(packaged?[]:[desktop]),'--user-data-dir='+profile],timeout:65000});
  const page=await app.firstWindow({timeout:50000});
  page.setDefaultTimeout(20000);
  const failures=[];
  page.on('pageerror',e=>failures.push(e.name));
  await page.locator('#device').filter({hasText:/待配置|@/}).waitFor();
  assert.equal(await page.title(),'Codex Devices');
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),1);
  assert.equal(await page.evaluate(()=>typeof window.require),'undefined');
  assert.deepEqual(failures,[]);
  return page;
}
const capture=async(page,name)=>{
  if(process.env.DEVICES_SHOTS)await page.screenshot({path:path.join(process.env.DEVICES_SHOTS,name+'.png')});
};
try{
  let page=await boot();
  await capture(page,'empty');
  await page.click('#fleetTab');
  await page.locator('#fleetStatus').filter({hasText:'SSH'}).waitFor();
  assert.ok(await page.locator('footer').isHidden());
  await page.click('#localTab');
  await page.click('#settings');
  await page.fill('#target','test@localhost');
  for(const id of ['background','keepLocked','reconnect']){
    assert(!await page.isChecked('#'+id));
    await page.check('#'+id);
  }
  await page.click('#save');
  await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},folder);
  await page.click('#addFolder');
  await page.locator('#folders strong').waitFor();
  assert.equal(await page.locator('.permission').innerText(),'只读');
  await page.click('.permission');
  await page.getByText('读写',{exact:true}).waitFor();
  await page.check('#remember');
  const application=process.platform==='darwin'?'/System/Applications/TextEdit.app':process.execPath;
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},application);
  await page.click('#addApp');
  await page.locator('#apps strong').waitFor();
  await page.click('#apps .access');
  await page.click('#policyCancel');
  assert.equal(await page.locator('#apps .access.saved').count(),0);
  const mac=process.platform==='darwin';
  const blender=path.join(dir,mac?'Blender.app':'blender.exe');
  if(mac)fs.mkdirSync(path.join(blender,'Contents','MacOS'),{recursive:true});
  fs.writeFileSync(mac?path.join(blender,'Contents','MacOS','Blender'):blender,'fixture');
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},blender);
  await page.click('#addBlender');
  await page.locator('#blenders strong').waitFor();
  assert.ok(await page.locator('#addBlender').isDisabled());
  for(const kind of ['folders','apps','blenders']){
    await page.click('#'+kind+' .access');
    await page.click('#policySave');
    await page.locator('#'+kind+' .access.saved').waitFor();
  }
  const native=await page.evaluate(async()=>(await window.devices.request('state')).state);
  await app.evaluate(({BrowserWindow},state)=>BrowserWindow.getAllWindows()[0].webContents.send('state',{...state,
    render:{phase:'rendering',frame:18,client:'Studio',scene:'Camera.blend',progress:53}}),native);
  await page.locator('#renderState').filter({hasText:'53%'}).waitFor();
  assert.equal(await page.locator('#renderProgress').getAttribute('value'),'53');
  await capture(page,'populated');
  await page.evaluate(()=>{
    fleetOpen=true;render(state);
    displayFleet({management:1,devices:[
      {id:'pc3-source',batchProtocol:1,agentProtocol:1,name:'Studio Mac',type:'desktop',grants:[{id:'a',label:'Projects',kind:'folder',write:true}],taskQueue:{pending:0},fileProtocol:1,renderProtocol:1},
      {id:'pc4-worker',batchProtocol:1,agentProtocol:1,name:'Studio PC',type:'desktop',grants:[{id:'b',label:'Output',kind:'folder',write:true},{kind:'blender',label:'Blender'}],taskQueue:{pending:0},renderQueue:{pending:1},fileProtocol:1}
    ],jobs:[{id:'demo-001',device:'pc4-worker',name:'Studio PC',phase:'rendering',progress:53,type:'render',created:Date.now()}]});
  });
  assert.equal(await page.locator('#devices li').count(),2);
  await page.locator('#jobs').filter({hasText:'53%'}).waitFor();
  await capture(page,'fleet');
  await page.click('#newJob');
  assert.equal(await page.locator('#jobTarget option').count(),1);
  await page.selectOption('#jobType','render');
  assert.equal(await page.locator('#jobTarget option').count(),1);
  await page.click('#dismissJob');
  await page.click('#jobs button');
  await page.click('#fleetNo');
  await page.click('#localTab');
  await app.evaluate(({BrowserWindow},state)=>BrowserWindow.getAllWindows()[0].webContents.send('state',state),native);
  await page.click('#webTab');
  if(process.platform==='darwin'){
    await page.getByText('检测 ego(lite)',{exact:true}).waitFor();
    assert(await page.locator('#share').isDisabled());
    assert(await page.locator('#extension').isHidden());
    await capture(page,'ego');
    assert(await page.locator('#egoPermissions').isDisabled());
    const saved=await page.evaluate(async()=>(await window.devices.request('state')).state);
    await app.evaluate(({BrowserWindow},state)=>{
      BrowserWindow.getAllWindows()[0].webContents.send('state',{...state,
        profiles:[{id:'sample',name:'Test Profile'}],profileId:'sample'});
    },saved);
    await page.click('#egoPermissions');
    assert.equal(await page.inputValue('#ports'),'');
    assert(!await page.isChecked('#autoWeb'));
    await page.fill('#ports','http://127.0.0.1:8080/');
    await page.click('#webSave');
    await page.locator('#webIssue').filter({hasText:'8080'}).waitFor();
    await page.fill('#ports','8080');
    await page.check('#autoWeb');
    await page.click('#webCancel');
    await page.click('#egoPermissions');
    assert.equal(await page.inputValue('#ports'),'');
    assert(!await page.isChecked('#autoWeb'));
    await capture(page,'permissions');
    await page.click('#webCancel');
    await app.evaluate(({BrowserWindow},state)=>BrowserWindow.getAllWindows()[0].webContents.send('state',state),saved);
  }else assert(await page.locator('#ego').isHidden());
  await page.click('#chrome');
  await page.getByText('获取配对码',{exact:true}).waitFor();
  await page.selectOption('#range','sites');
  await page.locator('#rangeInfo').filter({hasText:'指定'}).waitFor();
  await page.selectOption('#range','all');
  await page.locator('#rangeInfo').filter({hasText:'已登录'}).waitFor();
  assert.equal(await page.locator('#share').innerText(),'开始共享');
  await capture(page,'browser');
  await page.click('#localTab');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(600,580));
  await page.waitForTimeout(250);
  assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth&&document.querySelector('main').scrollWidth<=innerWidth));
  await capture(page,'small');
  await app.close();app=null;
  page=await boot();
  assert.equal(await page.locator('#status').innerText(),'未共享');
  assert.equal(await page.locator('.access.saved').count(),3);
  await page.click('#settings');
  for(const id of ['background','keepLocked','reconnect'])assert(await page.isChecked('#'+id));
  await page.click('#cancel');
  await page.click('#apps .access');
  await page.locator('#apps .access:not(.saved)').waitFor();
  await page.click('#webTab');
  await page.locator('#range').waitFor();
  assert.equal(await page.locator('#range').inputValue(),'all');
  await page.click('#localTab');
  assert.equal(await page.locator('.permission').first().innerText(),'读写');
  assert.equal(await page.locator('li strong').count(),3);
  await page.click('#folders button.plain');
  await page.click('#apps button.plain');
  await page.click('#blenders button.plain');
  await page.waitForFunction(()=>document.querySelector('#share').disabled);
  console.log('Window, picker results, access mode, restart without sharing and removal passed.');

  await app.evaluate(({ipcMain,BrowserWindow})=>{
    const view=BrowserWindow.getAllWindows()[0];
    view.setSize(800,730);
    ipcMain.removeHandler('devices');
    let agents=[];
    const channels=['trae','dsh','workbuddy'].map((provider,i)=>({
      id:'channel-'+i,provider,name:['TRAE 项目检查','DSH 模型实验','WorkBuddy 报告'][i],
      hours:1,mode:i===2?'mcp':'acp',online:i!==2,expires:Date.now()+3600000
    }));
    const messages=[];
    ipcMain.handle('devices',async (_event,op,data)=>{
      if(op==='prepareAgent'&&data.provider==='trae')return {error:'未找到可执行的 traecli。 [CLI_MISSING]'};
      if(op==='prepareAgent')return {selection:{file:'/usr/local/bin/dsh',cwd:'/project/demo'}};
      if(op==='inboxPrompt')return {prompt:'调用 agent_receive，使用 agent_check 检查状态，agent_reply 回复。'};
      if(op==='copyPrompt')return {};
      if(op!=='fleet')throw Error('Unexpected IPC');
      switch(data.op){
        case 'channels':return {fleet:{channels,messages}};
        case 'createInbox':{
          const c={...data,id:'customer',mode:'mcp',online:false,expires:Date.now()+3600000};
          channels.push(c);return {fleet:c};
        }
        case 'inboxConfig':return {fleet:{copied:true}};
        case 'removeChannel':channels.splice(channels.findIndex(c=>c.id===data.channel),1);return {fleet:{removed:true}};
        case 'sendMessage':{
          const m={...data,id:'task-'+messages.length,phase:data.replyTo?'queued':'done',created:Date.now(),updated:Date.now(),result:'<input id="injection">回复'};
          messages.unshift(m);
          return {fleet:{id:m.id}};
        }
        case 'cancelMessage':messages.find(m=>m.id===data.id).phase='cancelled';return {fleet:{ok:true}};
        case 'message':return {fleet:messages.find(m=>m.id===data.id)};
        case 'result':return {fleet:{result:{result:{path:'<button id="unsafe">untouched</button>'}}}};
        case 'agents':return {fleet:{agents}};
        case 'createAgent':{
          const agent={...data,id:'demo-agent',expires:Date.now()+3600000};
          agents=[agent];return {fleet:agent};
        }
        case 'agentConfig':return {fleet:{copied:true}};
        case 'revokeAgent':agents=[];return {fleet:{revoked:true}};
        case 'leave':return {};
        default:return {error:'Fixture has no active connection'};
      }
    });
  });
  await page.evaluate(()=>{
    fleetOpen=true;render(state);
    const shared={type:'desktop',agentProtocol:1,batchProtocol:1,renderProtocol:1,fileProtocol:1,taskQueue:{pending:0,capacity:8}};
    displayFleet({management:1,devices:[
      {...shared,id:'pc3-src',name:'Studio Mac',grants:[{kind:'folder',id:'a',label:'Projects',write:true}]},
      ...[4,5].map((n,i)=>({...shared,id:'pc'+n+'-worker',name:'Render '+n,grants:[{kind:'blender',label:'Blender',id:'b'},
        {kind:'app',id:'app',label:'Editor'}],renderQueue:{pending:i,capacity:8}}))
    ],jobs:[{id:'example-id',batch:'f90181c6-batch',batchSize:2,kind:'render',type:'render',name:'Render 4',
      device:'pc4-worker',phase:'rendering',progress:58,frame:1,created:Date.now()}]});
  });
  await page.evaluate(()=>{
    snapshot.jobs.push({id:'list-123',type:'workflow',kind:'task',device:'pc3-src',name:'Studio Mac',phase:'done',created:Date.now()});
    displayFleet(snapshot);
  });
  await page.getByRole('button',{name:'详情',exact:true}).click();
  await page.locator('#resultData').filter({hasText:'untouched'}).waitFor();
  assert.equal(await page.locator('#unsafe').count(),0);
  await page.click('#closeResult');
  await page.waitForFunction(()=>!waiting);
  await page.selectOption('#jobFilter','batch:f90181c6-batch');
  await page.locator('#batchCount').filter({hasText:'1 未确认'}).waitFor();
  await page.click('#cancelBatch');
  assert.equal(await page.evaluate(()=>planned.op),'cancelBatch');
  await page.click('#fleetNo');
  await page.click('#newBatch');
  const checks=page.locator('#batchTargets input[type=checkbox]');
  await checks.nth(0).check();
  assert.ok(await page.isDisabled('#reviewBatch'));
  await checks.nth(1).check();
  await page.selectOption('#batchTargets>div:nth-child(2) select','1');
  await page.click('#reviewBatch');
  assert.deepEqual(await page.evaluate(()=>planned.jobs.map(j=>j.steps[0].op)),['list','launch']);
  await page.click('#fleetNo');
  await page.selectOption('#batchType','frames');
  await page.fill('#frameScene','camera.blend');
  await checks.nth(0).check();
  await checks.nth(1).check();
  await page.fill('#frameLast','16');
  assert.ok(await page.isDisabled('#reviewBatch'));
  await page.fill('#frameLast','8');
  await page.locator('#batchSummary').filter({hasText:'8 帧'}).waitFor();
  await capture(page,'frames');
  await page.click('#reviewBatch');
  assert.deepEqual(await page.evaluate(()=>planned.workers),['pc4-worker','pc5-worker']);
  await page.click('#fleetNo');
  await page.click('#dismissBatch');
  await page.click('#openAgents');
  await page.locator('#agentList li').waitFor({state:'attached'});
  await page.click('#savedAgentTab');
  await page.locator('#agentList li').waitFor();
  await page.click('#newAgentTab');
  await page.fill('#agentName','Studio');
  assert.equal(await page.inputValue('#agentMode'),'read');
  assert.ok(await page.isDisabled('#createAgent'));
  await page.locator('#agentSessions input').first().check();
  await capture(page,'agents-new');
  await page.click('#createAgent');
  await page.locator('#agentList').filter({hasText:'Studio · 只读'}).waitFor();
  await capture(page,'agents');
  await page.getByRole('button',{name:'复制本机 SSH'}).click();
  await page.locator('#agentNotice').filter({hasText:'已复制本机 SSH'}).waitFor();
  await page.getByRole('button',{name:'复制主机直连'}).click();
  await page.locator('#agentNotice').filter({hasText:'已复制主机直连'}).waitFor();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(600,580));
  await page.waitForTimeout(250);
  assert.ok(await page.evaluate(()=>['agentManager','agentSessions'].every(id=>$(id).scrollWidth<=$(id).clientWidth)));
  await page.getByRole('button',{name:'撤销',exact:true}).click();
  await page.getByRole('button',{name:'确认撤销'}).click();
  await page.locator('#agentList').filter({hasText:'暂无有效配置'}).waitFor();
  await page.click('#newAgentTab');
  assert.ok(await page.evaluate(()=>['agentManager','agentSessions'].every(id=>$(id).scrollWidth<=$(id).clientWidth)));
  await page.click('#closeAgents');
  console.log('Workflow preview, frame allocation, batch selector and agent profile dialogs passed.');
  await page.click('#chatTab');
  await page.locator('#channelCount').filter({hasText:'3 个'}).waitFor();
  await page.click('#addChannel');
  assert.equal(await page.inputValue('#channelMode'),'acp');
  assert.ok(await page.isDisabled('#channelApply'));
  await page.click('#pickWorkspace');
  await page.locator('#traeHelp').waitFor();
  assert.ok(await page.isDisabled('#channelApply'));
  await page.click('#traeInbox');
  assert.equal(await page.inputValue('#channelMode'),'mcp');
  assert.ok(await page.isHidden('#traeHelp'));
  assert.ok(await page.isEnabled('#channelApply'));
  await page.click('[data-service=dsh]');
  await page.click('#pickWorkspace');
  await page.locator('#workspaceChoice').filter({hasText:'demo'}).waitFor();
  assert.ok(!await page.isDisabled('#channelApply'));
  await page.check('#autoAccept');
  await capture(page,'new-acp');
  await page.click('[data-service=workbuddy]');
  assert.equal(await page.inputValue('#channelMode'),'mcp');
  await page.selectOption('#channelMode','openapi');
  assert.equal(await page.isChecked('#autoAccept'),false);
  await page.fill('#buddyToken','fake-input');
  await page.click('[data-service=trae]');
  assert.equal(await page.inputValue('#buddyToken'),'');
  await page.selectOption('#channelMode','mcp');
  await page.fill('#channelName','TraeWork 设计');
  await page.click('#channelApply');
  await page.locator('#takePrompt').filter({hasText:'agent_receive'}).waitFor();
  await page.click('#copyInbox');
  await page.locator('#mailNotice').filter({hasText:'本机 SSH'}).waitFor();
  await page.click('#copyHostInbox');
  await page.locator('#mailNotice').filter({hasText:'主机直连'}).waitFor();
  await page.click('#copyPrompt');
  await page.locator('#mailNotice').filter({hasText:'已复制收件提示词'}).waitFor();
  await capture(page,'mailbox');
  await page.click('#mailClose');
  await page.locator('#channelCount').filter({hasText:'4 个'}).waitFor();
  assert.ok(await page.evaluate(()=>['channelList','collaboration'].every(id=>$(id).scrollWidth<=$(id).clientWidth)));
  await page.locator('#channelList li').first().getByText('发任务').click();
  await page.fill('#messageText','查看项目测试入口');
  await page.click('#sendMessage');
  await page.locator('#messageList li').first().getByText('查看').click();
  await page.locator('#readerAnswer').filter({hasText:'回复'}).waitFor();
  assert.equal(await page.locator('#injection').count(),0);
  await page.click('#readerNext');
  await page.locator('#deliveryHint').filter({hasText:'接续'}).waitFor();
  await page.fill('#messageText','只读检查');
  await page.click('#sendMessage');
  await page.locator('#messageList li').first().getByText('待领取').waitFor();
  await page.locator('#messageList li').first().getByText('查看').click();
  await page.click('#readerCancel');
  await page.click('#channelYes');
  await page.locator('#messageList li').first().getByText('已取消').waitFor();
  await page.locator('#channelList li').last().getByText('移除').click();
  await page.click('#channelYes');
  await page.locator('#channelCount').filter({hasText:'3 个'}).waitFor();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,730));
  await page.evaluate(()=>document.querySelector('main').scrollTop=0);
  await page.waitForTimeout(250);
  await capture(page,'collaboration');
  await page.click('#localTab');
  assert.equal(await page.locator('#channelList li').count(),0);
  console.log('Agent setup, MCP inbox, task submission, follow-up, cancellation and channel removal passed.');
}finally{
  await app?.close();
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
