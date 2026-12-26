import {spawn} from 'node:child_process';
import {sshArgs} from '../desktop/tunnel.mjs';

// This is a separate SSH session for management. No forwarded port or bearer
// credential is exposed to the renderer. Never replay a failed request.
export function fleetConnection({target,relay,dir},run=spawn){
  const args=sshArgs({target,relay,pin:!!dir,panel:true,port:27861,slot:1});
  const child=run(process.platform==='win32'?'ssh.exe':'/usr/bin/ssh',args,
    {cwd:dir,stdio:['pipe','pipe','ignore'],windowsHide:true});
  let closed=false,buffer='',pending,idle;
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(idle);
    clearTimeout(pending?.timer);
    pending?.reject(Error('管理连接已断开。请核对主机版本和 SSH 设置，再刷新列表。'));
    pending=undefined;
    child.stdin.destroy();
    child.kill();
  }
  for(const stream of [child,child.stdin,child.stdout])stream.on('error',close);
  child.once('close',close);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',part=>{
    buffer+=part;
    if(buffer.length>1536*1024)return close();
    if(!buffer.includes('\n'))return;
    if(!pending)return close();
    let reply;
    try{reply=JSON.parse(buffer.trim());}catch{return close();}
    buffer='';
    const item=pending;
    pending=undefined;
    clearTimeout(item.timer);
    idle=setTimeout(close,45000);
    if(reply.error)item.reject(Error('任务未执行。请核对设备、授权、路径和队列状态。'));
    else item.resolve(reply.result);
  });
  return {close,get closed(){return closed;},request(args){
    return new Promise((resolve,reject)=>{
      if(closed||pending)throw Error('管理连接忙，请稍后刷新。');
      if(!['overview','cancel','copy','render','disconnect'].includes(args?.op))throw Error('此操作不可用。');
      const payload=JSON.stringify(args);
      if(Buffer.byteLength(payload)>16384)throw Error('请求过长。');
      clearTimeout(idle);
      pending={resolve,reject,timer:setTimeout(close,36000)};
      child.stdin.write(payload+'\n');
    });
  }};
}
