import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';

const win=process.platform==='win32';
const fallback='%USERPROFILE%\\codex-devices\\relay.mjs';
export function validateTarget(target,relay) {
  if(typeof target!=='string'||!/^(?:[\w][\w.-]*@)?[\w][\w.-]*$/.test(target)) throw Error('请填写有效的 SSH 别名或 用户名@主机。');
  if(relay!==undefined && (typeof relay!=='string'||!/^[A-Za-z]:\\[a-zA-Z0-9._\\-]+\\relay\.mjs$/i.test(relay)))
    throw Error('主机脚本路径无效。');
}
export function sshArgs({target,relay,pin,port,slot,browser,ego=false,panel=false,agent,inbox=false,worker=false}) {
  validateTarget(target,relay);
  if(!Number.isInteger(slot)||slot<1||slot>16||!Number.isInteger(port)||port<1||port>65535) throw Error('设备编号或端口无效。');
  const args=['-T','-S','none','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ExitOnForwardFailure=yes',
    '-o','ForwardAgent=no','-o','ForwardX11=no','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=2','-o','ConnectTimeout=15'];
  if(pin) args.push('-p','22','-o','HostKeyAlias=codex-devices','-o','HostKeyAlgorithms=ssh-ed25519',
    '-o','UserKnownHostsFile=./host.pub','-o','GlobalKnownHostsFile='+(win?'NUL':'/dev/null'),'-o','UpdateHostKeys=no');
  if(inbox&&agent===undefined||worker&&(!panel||agent!==undefined))throw Error('无效的 Agent 配置。');
  if(agent!==undefined){
    if(!panel||typeof agent!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(agent))
      throw Error('无效的 Agent 配置。');
    const server=(relay||fallback).replace(/relay\.mjs$/i,'mcp.mjs');
    return [...args,'-o','ClearAllForwardings=yes',target,'cmd.exe /d /c node.exe "'+server+'" '+(inbox?'--inbox ':'--agent ')+agent];
  }
  if(panel)return [...args,target,'cmd.exe /d /c node.exe "'+(relay||fallback)+'" '+(worker?'worker':'panel')];
  args.push('-L','127.0.0.1:'+port+':127.0.0.1:'+(27960+slot),target,
    'cmd.exe /d /c node.exe "'+(relay||fallback)+'" '+slot+(ego?' ego':browser?' gui':' desktop'));
  return args;
}
export async function tunnel({slot,browser=false,ego=false,target,relay,pin,cwd,signal,onPair,onClose,run=spawn}) {
  signal.throwIfAborted();
  let port=27861;
  if(!browser||ego) {
    const listener=createServer();
    listener.listen(0,'127.0.0.1');
    await once(listener,'listening');
    port=listener.address().port;
    await new Promise(resolve=>listener.close(resolve));
  }
  const args=sshArgs({target,relay,pin,port,slot,browser,ego});
  signal.throwIfAborted();
  const child=run(win?'ssh.exe':'/usr/bin/ssh',args,{stdio:[browser?'pipe':'ignore','pipe','pipe'],windowsHide:true,cwd});
  let opened=false,ended=false,buf='',stderr='';
  const close=()=>{
    if(ended) return;
    if(browser) child.stdin.end('\n');
    child.kill();
  };
  child.stdin?.on('error',()=>{});
  child.stderr.on('data',s=>{stderr=(stderr+s).slice(-3000);});
  const connected=new Promise((resolve,reject)=>{
    const fail=(message,network=false)=>{clearTimeout(timer);reject(Object.assign(Error(message),{network}));close();};
    const timer=setTimeout(()=>fail('连接超时，请检查网络或重新选择编号。',true),30000);
    child.once('error',()=>fail('无法启动 OpenSSH。请检查系统 SSH 客户端。'));
    child.once('close',()=>{
      ended=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      const msg=/host key verification|host identification/i.test(stderr)?'服务器身份验证失败，请核对主机公钥。':
        /permission denied/i.test(stderr)?'SSH 登录失败，请确认本机的登录密钥可用。':
        /address already in use|EADDRINUSE|cannot listen|forwarding failed/i.test(stderr)?'编号或端口已占用。请换编号或关闭旧版连接。':
        opened?'连接已结束。':'未能连接，请检查服务器地址和设备编号。';
      const network=/timed out|broken pipe|connection (reset|closed|refused)|network is unreachable|no route to host|could not resolve hostname|EADDRINUSE/i.test(stderr)
        && !/host key|host identification|permission denied/i.test(stderr);
      if(!opened) reject(Object.assign(Error(msg),{network}));
      else if(!signal.aborted) onClose(msg,network||msg==='连接已结束。');
    });
    function cancel(){fail('已取消连接。');}
    signal.addEventListener('abort',cancel,{once:true});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',s=>{
      buf+=s;
      if(buf.length>1024)return fail('设备应答无效。');
      while(buf.includes('\n')) {
        const i=buf.indexOf('\n'),line=buf.slice(0,i).trim();
        buf=buf.slice(i+1);
        if(opened) {
          if(browser && line==='PAIRED' && !signal.aborted)onPair?.();
          continue;
        }
        const match=ego?/^EGO ([0-9a-f]{20})$/.exec(line):browser?/^Device slot (\d+) \| Pair within 5 minutes: ([0-9a-f]{20})$/.exec(line):
          /^DESKTOP ([0-9a-f]{20})$/.exec(line);
        if(!match || (browser && !ego && +match[1]!==slot))return fail('主机协议不匹配，请检查设备服务版本。');
        clearTimeout(timer);
        opened=true;
        resolve({port,code:match.at(-1)});
      }
    });
  });
  return connected;
}
