import path from 'node:path';
import {jobId} from '../desktop/render-schema.mjs';
import {spawn} from 'node:child_process';
import {sshArgs} from '../desktop/tunnel.mjs';

// SSH reads the same alias and pinned key as the panel, even when the
// consuming MCP application uses a completely different working directory.
export function agentSshEntry({target,relay,dir},id){
  if(!jobId(id))throw Error('Agent 编号无效。');
  const args=sshArgs({target,relay,pin:!!dir,panel:true,port:27861,slot:1,agent:id});
  if(dir){
    const key=path.resolve(dir,'host.pub').replaceAll('\\','/');
    if(/["%\r\n$]/.test(key))throw Error('配置目录包含 SSH 不支持的字符。');
    const index=args.indexOf('UserKnownHostsFile=./host.pub');
    if(index<0)throw Error('未找到主机公钥配置。');
    args[index]='UserKnownHostsFile="'+key+'"';
  }
  return {command:process.platform==='win32'?'ssh.exe':'/usr/bin/ssh',args};
}
const errors={
  'Invalid agent settings':'请核对名称、权限、时限和会话选择。',
  'Agent access expired or revoked':'此配置已过期或已撤销，请刷新。',
  'Too many agents':'最多支持 32 个有效配置，请先撤销不用的配置。',
  'Session unavailable or outdated':'共享已结束或主机进程版本过旧，请刷新并重新选择会话。',
  'Session unavailable or full':'设备已离线或队列已满，请刷新后再检查。',
  'Insufficient render capacity':'渲染队列剩余位置不足，请缩短帧区间。',
  'Device offline':'设备已离线，请刷新列表。',
  'Batch unavailable':'当前会话中找不到该批次，请刷新列表。',
  OUTPUT_EXISTS:'至少一个输出文件已存在，请更换命名模板或帧区间。',
  'Output already queued':'此输出文件正在排队，请使用新的文件名。',
  'Publication in progress':'文件正在保存，请稍后查看结果。'
};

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
    pending?.reject(Error('管理连接已断开。请刷新核实任务和配置，避免重复提交。'));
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
    if(reply.error)item.reject(Error(Object.hasOwn(errors,reply.error)?errors[reply.error]:'请核对主机版本、授权范围、相对路径和队列状态。'));
    else item.resolve(reply.result);
  });
  return {close,get closed(){return closed;},request(args){
    return new Promise((resolve,reject)=>{
      if(closed||pending)throw Error('管理连接忙，请稍后刷新。');
      if(!['overview','result','cancel','copy','render','disconnect','agents','agentConfig','createAgent','revokeAgent','dispatch','frames','cancelBatch'].includes(args?.op))throw Error('此操作不可用。');
      const payload=JSON.stringify(args);
      if(Buffer.byteLength(payload)>16384)throw Error('请求过长。');
      clearTimeout(idle);
      pending={resolve,reject,timer:setTimeout(close,36000)};
      child.stdin.write(payload+'\n');
    });
  }};
}
