import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {browserLink} from '../gui/link.mjs';
import {startRelay,validateAction} from '../relay.mjs';
import {invoke} from '../mcp.mjs';

test('browser commands require explicit scope, exact origins, tab IDs and known arguments',()=>{
  const device={scope:'sites',sites:['https://one.test']};
  const check=action=>validateAction({kind:'browser',...action},device);
  check({op:'open',url:'https://one.test/page'});
  for(const url of ['javascript:alert(1)','file:///etc','https://two.test','https://one.test:8000','https://me@one.test'])
    assert.throws(()=>check({op:'open',url}));
  assert.throws(()=>check({op:'navigate',url:'https://one.test'}));
  assert.throws(()=>check({op:'scroll',tab:1,dy:-5001}));
  assert.throws(()=>check({op:'tabs',script:'alert(1)'}));
  assert.throws(()=>validateAction({kind:'snapshot'},device));
  assert.throws(()=>validateAction({kind:'browser',op:'tabs'}));
});
test('browser sharing through the actual extension, local link and host relay',{timeout:240000},async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'device-multi-'));
  let ctx,relay,pairing;
  const host={target:'test@localhost'};
  const site=http.createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end('<title>'+req.headers.host.split(':')[0]+'</title><main style="height:2500px">Test page '+
      '<input type="search" aria-label="Search"><button onclick="this.textContent=\'Sent\'">Send</button>'+
      '<a href="/next">More</a><a href="http://three.test/">Outside</a><select aria-label="Size"><option>Small</option><option>Large</option></select></main>');
  });
  const forward=net.createServer(socket=>{
    const back=net.connect(relay.port,'127.0.0.1');
    socket.on('error',()=>back.destroy());
    back.on('error',()=>socket.destroy());
    socket.pipe(back).pipe(socket);
    socket.on('close',()=>back.destroy());
    back.on('close',()=>socket.destroy());
  });
  try{
    await new Promise((resolve,reject)=>{forward.once('error',reject);forward.listen(27861,'127.0.0.1',resolve);});
    await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));
    const origin=name=>'http://'+name+'.test:'+site.address().port;
    const extension=path.join(dir,'extension');
    await fs.cp(path.resolve(import.meta.dirname,'../extension'),extension,{recursive:true});
    // Simulate Chrome's own permission sheet accepting the optional hosts in this disposable profile.
    const file=path.join(extension,'manifest.json');
    const manifest=JSON.parse(await fs.readFile(file,'utf8'));
    manifest.host_permissions.push(...manifest.optional_host_permissions);
    delete manifest.optional_host_permissions;
    await fs.writeFile(file,JSON.stringify(manifest));
    ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:[
      '--disable-extensions-except='+extension,'--load-extension='+extension,
      '--no-proxy-server','--host-resolver-rules=MAP *.test 127.0.0.1'
    ]});
    ctx.setDefaultTimeout(15000);
    ctx.on('page',page=>page.on('pageerror',e=>console.error(e.message)));
    const tab=ctx.pages()[0]||await ctx.newPage();
    await tab.goto(origin('one'));
    const other=await ctx.newPage();
    await other.goto(origin('three'));
    const link=browserLink(dir,async url=>{const wake=await ctx.newPage();await wake.goto(url);});
    async function start(scope){
      pairing=new AbortController();
      relay=await startRelay({slot:13,dir,onPair:()=>pairing.abort(),timeout:19000});
      const panel=ctx.waitForEvent('page',p=>p.url().includes('panel.html'));
      await link.start({host,scope,name:'Test Mac',code:relay.code,signal:pairing.signal});
      const p=await panel;
      await p.waitForFunction(()=>!document.querySelector('#pair').hidden||!document.querySelector('#session').hidden||document.querySelector('#message').textContent);
      assert.equal(await p.locator('#message').innerText(),'');
      return p;
    }
    async function active(panel){
      await panel.waitForFunction(()=>!document.querySelector('#session').hidden||document.querySelector('#message').textContent);
      assert.equal(await panel.locator('#message').innerText(),'');
      const {devices:[device]}=await invoke('devices_list',{},dir);
      assert.equal(device.name,'Test Mac');
      return async(op,args={})=>(await invoke('device_browser',{device:device.id,op,...args},dir)).result;
    }
    async function stop(panel){
      await panel.click('#stop');
      await panel.waitForTimeout(400);
      assert.deepEqual((await invoke('devices_list',{},dir)).devices,[]);
      await panel.close();
      await relay.close();
    }
    const panel=await start('sites');
    await panel.fill('#sites',origin('one')+'\n'+origin('two'));
    await panel.fill('#code',relay.code);
    await panel.check('#remember');
    await panel.click('#start');
    const call=await active(panel);
    let dropped=false;
    await panel.route('http://127.0.0.1:27861/poll',route=>{
      dropped=true;
      return route.abort('connectionreset');
    },{times:1});
    await panel.locator('#status').filter({hasText:'正在重连'}).waitFor();
    await panel.locator('#status').filter({hasText:'共享中'}).waitFor();
    assert(dropped);
    assert.equal(link.saved(host).scope,'sites');
    assert.equal(link.saved({target:'other'}),null);
    const tabs=(await call('tabs')).tabs;
    assert.equal(tabs.length,1);
    const id=tabs[0].tab;
    const snap=async(tab=id)=>call('snapshot',{tab});
    assert.equal((await call('wait',{tab:id,query:'Test page'})).found,true);
    assert.equal((await call('find',{tab:id,query:'Send'})).elements.length,1);
    const first=await snap();
    await assert.rejects(call('open',{url:'https://three.test'}),/outside shared scope/);
    await assert.rejects(call('click',{tab:id,ref:first.elements[3].ref}),/OUT_OF_SCOPE/);
    await call('fill',{tab:id,ref:first.elements[0].ref,text:'hello'});
    assert.equal(await tab.locator('input').inputValue(),'hello');
    const picker=(await snap()).elements.find(el=>el.tag==='select');
    assert.deepEqual(picker.options,['Small','Large']);
    const change=call('fill',{tab:id,ref:picker.ref,text:'Large'});
    await panel.click('#allow');
    await change;
    assert.equal(await tab.locator('select').inputValue(),'Large');
    const send=(await snap()).elements[1];
    const denied=assert.rejects(call('click',{tab:id,ref:send.ref}),/declined/);
    await panel.click('#reject');
    await denied;
    assert.equal(await tab.locator('button').innerText(),'Send');
    const allowed=call('click',{tab:id,ref:send.ref});
    await panel.click('#allow');
    await allowed;
    assert.equal(await tab.locator('button').innerText(),'Sent');
    const scroll=await call('scroll',{tab:id,dy:500});
    assert(scroll.y>0);
    const before=await snap();
    await call('reload',{tab:id});
    await tab.waitForLoadState();
    await assert.rejects(call('click',{tab:id,ref:before.elements[2].ref}),/REFRESH_SNAPSHOT|declined/);
    await call('click',{tab:id,ref:(await snap()).elements[2].ref});
    await tab.waitForURL(origin('one')+'/next');
    const opened=await call('open',{url:origin('two')+'/'});
    assert.equal((await snap(opened.tab)).title,'two.test');
    await call('focus',{tab:id});
    await call('navigate',{tab:id,url:origin('two')+'/other'});
    await tab.waitForURL(origin('two')+'/other');
    assert.equal((await snap()).title,'two.test');
    await tab.goto(origin('three'));
    await assert.rejects(snap(),/OUT_OF_SCOPE/);
    await stop(panel);
    const second=await start('sites');
    const reconnected=await active(second);
    assert.equal((await reconnected('tabs')).tabs.length,1);
    await stop(second);
    const all=await start('all');
    assert.equal(await all.locator('#pair').isVisible(),true);
    await all.fill('#code',relay.code);
    await all.click('#start');
    const full=await active(all);
    assert.equal((await full('tabs')).tabs.length,3);
    await assert.rejects(full('open',{url:'http://127.0.0.1:27862/start'}),/OUT_OF_SCOPE/);
    await stop(all);
    link.forget();
    assert.equal(link.saved(host),null);
    const forgotten=await start('sites');
    assert.equal(await forgotten.locator('#pair').isVisible(),true);
    assert.deepEqual((await invoke('devices_list',{},dir)).devices,[]);
  }finally{
    pairing?.abort();
    await ctx?.close();
    forward.close();
    site.close();
    await relay?.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  }
});
