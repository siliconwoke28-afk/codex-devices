import path from 'node:path';
import {jobId} from '../desktop/render-schema.mjs';
import {spawn} from 'node:child_process';
import {sshArgs} from '../desktop/tunnel.mjs';

// SSH reads the same alias and pinned key as the panel, even when the
// consuming MCP application uses a completely different working directory.
export function agentSshEntry({target,relay,dir},id,inbox=false){
  if(!jobId(id))throw Error('Agent 编号无效。');
  const args=sshArgs({target,relay,pin:!!dir,panel:true,port:27861,slot:1,agent:id,inbox});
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
  'Channel unavailable':'此通道已停止、过期或被移除。请刷新列表。',
  'Message unavailable':'任务已取消或已过期。请查看最新状态。',
  'Channel full':'通道或任务数量已达上限，请移除不用的通道或等待队列空闲。',
  'Cannot continue':'只能接续同一连接中最近一次成功的 ACP 任务。',
  'Invalid collaboration request':'请核对接单端名称、任务内容和有效期。',
  'Duplicate request':'此请求编号已用于其他任务，请先检查任务记录。',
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
export function fleetConnection({target,relay,dir},run=spawn,worker=false){
  const args=sshArgs({target,relay,pin:!!dir,panel:true,port:27861,slot:1,worker});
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
    if(worker&&child.stdin.writable){
      child.stdin.end();
      const kill=setTimeout(()=>child.kill(),2500).unref();
      child.once('close',()=>clearTimeout(kill));
    }else{
      child.stdin.destroy();
      child.kill();
    }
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
    if(reply.error)item.reject(Object.assign(Error(Object.hasOwn(errors,reply.error)?errors[reply.error]:'请核对主机版本、授权范围、相对路径和队列状态。'),{reason:reply.error}));
    else item.resolve(reply.result);
  });
  return {close,get closed(){return closed;},request(args){
    return new Promise((resolve,reject)=>{
      if(closed||pending)throw Error('管理连接忙，请稍后刷新。');
      if(!(worker?['workerStart','receive','check','reply']:['channels','createInbox','removeChannel','inboxConfig','sendMessage','message','cancelMessage','messages','overview','result','cancel','copy','render','disconnect','agents','agentConfig','createAgent','revokeAgent','dispatch','frames','cancelBatch']).includes(args?.op))throw Error('此操作不可用。');
      const payload=JSON.stringify(args);
      if(Buffer.byteLength(payload)>(worker?200000:args.op==='sendMessage'?65536:16384))throw Error('请求过长。');
      clearTimeout(idle);
      pending={resolve,reject,timer:setTimeout(close,36000)};
      child.stdin.write(payload+'\n');
    });
  }};
}
