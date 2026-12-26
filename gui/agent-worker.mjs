import {setTimeout as delay} from 'node:timers/promises';
import {fleetConnection} from './fleet.mjs';

const errors={
  CLI_MISSING:'未找到可执行的命令。请安装 CLI 或手动选择命令文件。',
  CLI_SELECTION:'请选择有执行权限的 CLI 命令文件。桌面应用不能作为 CLI 启动。',
  CLI_CHANGED:'命令文件已更新，请重新选择。',
  ACP_EXIT:'CLI 已退出。请检查版本、登录状态和执行权限。',
  ACP_TIMEOUT:'CLI 响应超时。请先在终端完成登录和初始配置。',
  ACP_AUTH:'请先在本机终端登录此 Agent。',
  ACP_PROTOCOL:'此版本未返回标准 ACP v1 消息。请检查 CLI 版本。',
  ACP_REQUEST:'Agent 拒绝了请求。请检查登录、项目及模型可用性。',
  ACP_INCOMPLETE:'本次回复未完整结束。',
  ACP_EMPTY:'未收到可用的文本回复。',
  CANNOT_CONTINUE:'原对话已结束，请新建任务。',
  REPLY_TOO_LARGE:'回复超过 32000 字符，请缩短任务或分段返回。',
  DECLINED:'本机未批准任务。',
  TOOL_DECLINED:'本机未批准工具操作。',
  WB_AUTH:'需要有效的 WorkBuddy 开放平台访问令牌和本地助理读写权限。',
  WB_OFFLINE:'WorkBuddy 本地助理不在线。',
  WB_NETWORK:'无法连接 WorkBuddy 开放平台。',
  WB_PROTOCOL:'WorkBuddy 返回异常。请检查令牌、接口权限和应用版本。',
  WB_UNCERTAIN:'发送结果不确定，请先在 WorkBuddy 检查原对话。请勿重复发送。',
  WB_CONCURRENT:'检测到其他对话，已停止回传。请在 WorkBuddy 核对结果。',
  WB_UNMATCHED:'未识别任务专属回复标记。请在 WorkBuddy 核对结果。',
  CANCELLED:'任务已停止。',
  AGENT_OFFLINE:'接单端已离线。请核实原任务，避免重复操作。',
  AGENT_ERROR:'任务未完成，请在本机检查接单程序。'
};
export const diagnostic=e=>Object.hasOwn(errors,e.message)?errors[e.message]+' ['+e.message+']':
  !e.code&&/[\u4e00-\u9fff]/.test(e.message)?e.message:errors.AGENT_ERROR;
const failure=e=>Object.hasOwn(errors,e.message)?e.message:'AGENT_ERROR';

// A separate foreground SSH process owns one local agent. No host-supplied
// path, arguments or token ever reach the launcher.
export async function serveAgent({host,provider,name,hours,agent,approve,signal,notify,open=fleetConnection,interval=1100}){
  let wire;
  const close=()=>{wire?.close();agent.stop();};
  signal.throwIfAborted();
  signal.addEventListener('abort',close,{once:true});
  try{
    await agent.ready(signal);
    signal.throwIfAborted();
    wire=open(host,undefined,true);
    const channel=await wire.request({op:'workerStart',provider,name,hours});
    const update=(phase,note)=>notify({id:channel.id,expires:channel.expires,phase,note});
    update('ready','等待 Codex 派发任务');
    while(!signal.aborted){
      const task=await wire.request({op:'receive',wait:8});
      if(task.empty)continue;
      if(!task.message)throw Error('AGENT_OFFLINE');
      const message=task.message;
      const {id}=message;
      const controller=new AbortController();
      const active=AbortSignal.any([controller.signal,signal]);
      let reply,progress,reported;
      let inFlight=Promise.resolve();
      const call=args=>{
        const pending=inFlight.then(()=>{
          active.throwIfAborted();
          return wire.request(args);
        });
        inFlight=pending.catch(()=>{});
        return pending;
      };
      const check=async()=>{
        const status=await call({op:'check',id});
        if(status.phase!=='running')throw Error('CANCELLED');
      };
      let lastUpdate=0,visible;
      const report=text=>{
        if(active.aborted)return;
        progress=text;
        if(Date.now()-lastUpdate>=450){lastUpdate=Date.now();update('running',visible=text);}
      };
      const ask=async(text,tool=false)=>{
        const yes=await approve({text,tool,provider,continuing:!!message.replyTo},active);
        if(yes)await check();
        return yes;
      };
      update('running','正在核对任务授权');
      try{
        const run=(async()=>{
          if(!await ask(message.prompt))throw Error('DECLINED');
          active.throwIfAborted();
          return agent.run({message,signal:active,progress:report,check,permission:text=>ask(text,true)});
        })().then(text=>{
          if(typeof text!=='string'||!text.trim()||text.length>32000||!text.isWellFormed()||/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(text))
            throw Error('AGENT_ERROR');
          reply={phase:'done',text};
        }).catch(e=>{reply={phase:'failed',text:failure(e)};});
        while(!active.aborted){
          const timer=new AbortController();
          try{await Promise.race([run,delay(interval,undefined,{signal:timer.signal})]);}finally{timer.abort();}
          active.throwIfAborted();
          if(progress&&progress!==visible&&!reply){
            lastUpdate=Date.now();update('running',visible=progress);
          }
          const args=reply?{op:'reply',id,...reply}:progress&&progress!==reported?
            {op:'reply',id,phase:'progress',text:reported=progress}:{op:'check',id};
          let result;
          try{result=await call(args);}
          catch(e){if(e.reason!=='Message unavailable')throw e;}
          if(result?.phase==='running')continue;
          if(!result||result.phase!==reply?.phase){
            controller.abort();
            await run;
            update('ready',errors.CANCELLED);
          }else update('ready',reply.phase==='done'?'回复已送达':errors[reply.text]);
          break;
        }
      }finally{controller.abort();}
    }
  }finally{
    signal.removeEventListener('abort',close);
    close();
  }
}

export const inboxPrompt='请调用 agent_receive，wait 设为 20 秒。收到任务后，先用 agent_check 检查是否仍有效，按我的本机授权范围处理，需要额外权限时向我确认。可用 agent_reply 报告 progress，完成后用相同 id 回复 done 或 failed 和结果。任务为空时请告诉我，忙碌或已取消时不要重复执行。';
