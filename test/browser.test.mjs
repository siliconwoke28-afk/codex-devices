import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { startRelay } from '../relay.mjs';
import { invoke } from '../mcp.mjs';

test('Chromium extension and relay: snapshot, decisions, stale element and navigation', {timeout:150000}, async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'device-web-'));
  let ctx,relay;
  const site=http.createServer((req,res)=>{
    res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end('<title>Demo</title><p id="v">Orders</p><input aria-label="Search"><input type="password" value="hidden-pass">'+
      '<button onclick="document.querySelector(\'#v\').textContent=\'Clicked\'">Go</button>');
  });
  const forward=net.createServer(socket=>{
    const back=net.connect(relay.port,'127.0.0.1');
    socket.on('error',()=>back.destroy());
    back.on('error',()=>socket.destroy());
    socket.pipe(back).pipe(socket);
    socket.on('close',()=>back.destroy());
    back.on('close',()=>socket.destroy());
  });
  const listen=(s,port)=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(port,'127.0.0.1',resolve);});
  try {
    await listen(site,0);
    relay=await startRelay({dir,slot:14,timeout:19000});
    await listen(forward,27861);
    const extension=path.resolve(import.meta.dirname,'../extension');
    ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:[
      '--disable-extensions-except='+extension,'--load-extension='+extension
    ]});
    // Match the multi-tab test's UI budget on cold, resource-constrained runners.
    // Keep the approval deadline and the production extension unchanged.
    ctx.setDefaultTimeout(15000);
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const tab=ctx.pages()[0] || await ctx.newPage();
    const url='http://127.0.0.1:'+site.address().port+'/';
    await tab.goto(url);
    const tabId=await worker.evaluate(async url=>(await chrome.tabs.query({url:url+'*'}))[0].id,url);
    const panel=await ctx.newPage();
    panel.on('pageerror',e=>console.error(e.message));
    panel.on('requestfailed',req=>console.error(req.url(),req.failure()));
    await panel.goto(new URL('panel.html?tab='+tabId,worker.url()).href);
    await panel.locator('#name').fill('Demo PC');
    await panel.locator('#code').fill(relay.code);
    await panel.locator('#start').click();
    await panel.waitForFunction(()=>!document.querySelector('#session').hidden || document.querySelector('#message').textContent);
    assert.equal(await panel.locator('#message').textContent(),'');
    const {devices:[device]}=await invoke('devices_list',{},dir);
    assert.equal(device.name,'Demo PC');
    const call=(kind,args={})=>invoke('device_'+kind,{device:device.id,...args},dir);
    const snapshot=async()=>(await call('snapshot')).result;
    const first=await snapshot();
    assert(!JSON.stringify(first).includes('hidden-pass'));
    assert.equal(first.elements.length,2);
    const [field,button]=first.elements;
    const denied=assert.rejects(call('click',{ref:button.ref}),/declined/);
    await panel.locator('#reject').click();
    await denied;
    assert.equal(await tab.locator('#v').innerText(),'Orders');
    const fill=call('fill',{ref:field.ref,text:'Local input'});
    await panel.locator('#allow').click();
    await fill;
    assert.equal(await tab.locator('input').first().inputValue(),'Local input');
    await assert.rejects(call('click',{ref:button.ref}),/declined/);
    const second=await snapshot();
    const changed=assert.rejects(call('click',{ref:second.elements[1].ref}),/declined/);
    await Promise.race([
      panel.locator('#allow').waitFor(),
      changed.then(()=>assert.fail('Click was declined before approval could be reviewed'))
    ]);
    await tab.locator('button').evaluate(el=>el.textContent='Changed');
    await panel.locator('#allow').click();
    await changed;
    assert.equal(await tab.locator('#v').innerText(),'Orders');
    const third=await snapshot();
    const click=call('click',{ref:third.elements[1].ref});
    await panel.locator('#allow').click();
    await click;
    assert.equal(await tab.locator('#v').innerText(),'Clicked');
    await tab.reload();
    await panel.locator('#session').waitFor({state:'hidden'});
    await panel.waitForTimeout(400);
    assert.deepEqual((await invoke('devices_list',{},dir)).devices,[]);
  } finally {
    await ctx?.close();
    forward.close();
    site.close();
    await relay?.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
});
