import {execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {randomInt} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import {tunnel} from './tunnel.mjs';
import {grantLocal} from './files.mjs';
import {share} from './session.mjs';

const win=process.platform==='win32';
const base=new URL('../',import.meta.url);
const preset=new URL('desktop.json',base);
const stop=new AbortController();
const terminal=createInterface({input:process.stdin,output:process.stdout});
const safe=text=>text.replace(/[\p{C}\u2028\u2029]/gu,'?');
const log=text=>console.log(safe(text));
function shutdown() {
  if(stop.signal.aborted) return;
  stop.abort();
  terminal.close();
}
for(const signal of ['SIGINT','SIGHUP','SIGTERM']) process.once(signal,shutdown);
terminal.once('close',shutdown);
terminal.once('SIGINT',shutdown);
terminal.on('line',line=>{if(line.trim()==='q') shutdown();});
async function ask(prompt,signal=stop.signal) {
  signal.throwIfAborted();
  const answer=(await terminal.question(prompt,{signal})).trim();
  if(answer==='q') {shutdown();stop.signal.throwIfAborted();}
  return answer;
}
function choose(app) {
  const cmd=win?'powershell.exe':'/usr/bin/osascript';
  const args=win?['-NoProfile','-STA','-Command',
    'Add-Type -AssemblyName System.Windows.Forms;[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);'+
    (app?"$d=New-Object Windows.Forms.OpenFileDialog;$d.Filter='Application (*.exe)|*.exe';":"$d=New-Object Windows.Forms.FolderBrowserDialog;")+
    'if($d.ShowDialog() -eq "OK"){[Console]::Write($d.'+(app?'FileName':'SelectedPath')+')}']:
    ['-e',app?'POSIX path of (choose application as alias)':'POSIX path of (choose folder)'];
  return execFileSync(cmd,args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim();
}
async function select() {
  const locals=[];
  console.log('Codex Devices 1.2.0   •   本机授权\n只选择你信任的文件夹和软件。共享后，主机能直接读取文件夹内的文件。\n写入和软件操作需当场确认。软件自身可以访问其他文件，请留意操作内容。');
  while(!stop.signal.aborted) {
    locals.forEach((l,i)=>log((i+1)+'  '+(l.grant.kind==='blender'?'渲染':l.grant.kind==='app'?'程序':l.grant.write?'读写':'只读')+'  '+l.root));
    const mode=await ask('r 只读目录 / w 读写目录 / a 程序 / b Blender 渲染 / - 移除末项 / s 开始 / q 退出 > ');
    if(mode==='s' && locals.length) break;
    if(mode==='-') {locals.pop();continue;}
    if(!['r','w','a','b'].includes(mode) || locals.length>=16) continue;
    const app=mode==='a'||mode==='b';
    if(mode==='b'&&locals.some(l=>l.grant.kind==='blender')){log('只可选择一个 Blender。');continue;}
    const input=await ask('回车打开系统选择器，或输入完整路径 > ');
    try {
      const file=input?input.replace(/^"(.*)"$/,'$1'):choose(app);
      if(!file) continue;
      const local=grantLocal(file,mode==='b'?'blender':app?'app':'folder',mode==='w');
      if(!locals.some(l=>l.root===local.root)) locals.push(local);
    } catch {log('已取消或路径不符合要求。请选择本机目录、.exe 或 .app。');}
  }
  return locals;
}
async function approve(data,signal) {
  const code=String(randomInt(1000,10000));
  const all=AbortSignal.any([signal,stop.signal]);
  console.log('以下为远端请求数据。请核对本机路径、操作和内容。');
  const {path:target,action:a,control}=data;
  const labels={receive:'接收新的文件',pressNamed:'按下指定控件',setNamed:'填写指定控件',begin:'调用 Blender 渲染并返回 PNG，仅接受可信工程',save:'接收新的渲染结果',write:'写文件',mkdir:'创建目录',move:'移动',copy:'复制',trash:'移入暂存区',restore:'恢复',
    launch:'启动程序',focus:'切到前台',inspect:'读取窗口文字与控件',press:'按下控件',set:'更改输入框',close:'请求关闭程序'};
  log('操作  '+labels[a.op]);
  log('授权目标  '+target);
  if(a.path) log('相对路径  '+JSON.stringify(a.path));
  if(a.to) log('移动或复制到  '+JSON.stringify(a.to));
  if(control) log('控件  '+JSON.stringify(control));
  if(a.text!==undefined) {
    log('内容 ('+(a.encoding||'utf8')+')  '+JSON.stringify(a.text));
    if(a.op==='write') log(a.revision?'将替换已有文件。':'将新建文件。');
  }
  return await ask('仅同意本次请输入 '+code+'，回车拒绝，q 退出 > ',all)===code;
}

async function connect(slot) {
  const cfg=existsSync(preset)?JSON.parse(readFileSync(preset,'utf8')):null;
  const target=cfg?.target || await ask('已通过密钥验证的 SSH 别名或 用户名@主机 > ');
  return tunnel({target,relay:cfg?.relay,pin:!!cfg,slot,cwd:base,signal:stop.signal,
    onClose:()=>{log('SSH 已断开。');shutdown();}});
}

try {
  if(!process.stdin.isTTY || !process.stdout.isTTY || !['win32','darwin'].includes(process.platform))
    throw Error('请从 Windows 或 Mac 的本机交互终端启动。');
  const locals=await select();
  const slot=Number(await ask('设备编号 1–16，请避开已用编号 ['+(win?4:3)+'] > ')||(win?4:3));
  if(!Number.isInteger(slot)||slot<1||slot>16) throw Error('设备编号无效。');
  const name=await ask('设备名称，使用中文、字母或数字，回车采用默认值 > ')||((win?'Windows':'Mac')+'-'+slot);
  if(!/^[\p{L}\p{N} _.-]{1,32}$/u.test(name)) throw Error('名称无效。');
  const connection=await connect(slot);
  await share({...connection,locals,name,approve,log,signal:stop.signal});
} catch(e) {
  if(!stop.signal.aborted) {log(e.message);process.exitCode=1;}
} finally {
  shutdown();
  console.log('已停止共享。');
}
