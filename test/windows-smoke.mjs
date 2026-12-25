// Opt-in UI Automation smoke test. The only target is a disposable test form.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {grantLocal} from '../desktop/files.mjs';
import {appAction} from '../desktop/apps.mjs';

if(process.platform!=='win32') throw Error('Windows interactive desktop only');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'devices-ui-'));
const exe=path.join(folder,'Probe'+randomUUID().slice(0,8)+'.exe');
const src=path.join(folder,'probe.cs');
let child;
try {
  fs.writeFileSync(src,[
    'using System; using System.Windows; using System.Windows.Controls; using System.Windows.Threading;',
    'class Probe:Window {',
    '[STAThread] static void Main(){',
    'var form=new Probe{Title="Devices test",Width=270,Height=140,ShowActivated=false};',
    'var input=new TextBox();',
    'var secret=new PasswordBox{Password="private"};',
    'var button=new Button{Content="Test"};',
    'button.Click+=(s,e)=>{form.Title="Result "+input.Text;};',
    'var p=new StackPanel();p.Children.Add(input);p.Children.Add(secret);p.Children.Add(button);form.Content=p;',
    'var timer=new DispatcherTimer{Interval=TimeSpan.FromSeconds(45)};timer.Tick+=(s,e)=>form.Close();timer.Start();',
    'new Application().Run(form);}}'
  ].join('\n'));
  const framework=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319');
  execFileSync(path.join(framework,'csc.exe'),['/nologo','/target:winexe','/out:'+exe,
    ...['PresentationFramework','PresentationCore','WindowsBase'].map(lib=>'/r:'+path.join(framework,'WPF',lib+'.dll')),
    '/r:System.Xaml.dll',src],{windowsHide:true});
  const local=grantLocal(exe,'app');
  const call=(op,props)=>appAction(local,{op,grant:local.grant.id,kind:'app',...props});
  child=spawn(local.root,[],{stdio:'ignore'});
  await delay(1500);
  const result=await call('inspect');
  assert(!JSON.stringify(result).includes('private'));
  const inputs=result.controls.filter(c=>c.set);
  assert.equal(inputs.length,1);
  await call('set',{ref:inputs[0].ref,text:'测试'});
  const buttons=(await call('inspect')).controls.filter(c=>c.press && c.label==='Test');
  assert.equal(buttons.length,1);
  await call('press',{ref:buttons[0].ref});
  await delay(200);
  assert((await call('inspect')).controls.some(c=>c.label==='Result 测试'));
  await call('close');
  await delay(600);
  assert.equal(child.exitCode,0);
  console.log('Windows UI Automation inspect, password exclusion, set, press and close passed.');
} finally {
  if(child && child.exitCode===null) {child.kill();await delay(400);}
  fs.rmSync(folder,{recursive:true,force:true,maxRetries:4});
}
