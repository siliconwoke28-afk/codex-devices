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
    displayFleet({devices:[
      {id:'pc3-source',name:'Studio Mac',type:'desktop',grants:[{id:'a',label:'Projects',kind:'folder',write:true}],taskQueue:{pending:0},fileProtocol:1,renderProtocol:1},
      {id:'pc4-worker',name:'Studio PC',type:'desktop',grants:[{id:'b',label:'Output',kind:'folder',write:true},{kind:'blender',label:'Blender'}],taskQueue:{pending:0},renderQueue:{pending:1},fileProtocol:1}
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
}finally{
  await app?.close();
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
