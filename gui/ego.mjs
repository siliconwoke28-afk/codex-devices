import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {post} from '../desktop/session.mjs';
import {runner} from './ego-runner.mjs';

const danger=/delete|remove|cancel|confirm|log.?in|log.?out|sign.?(in|out)|unsubscribe|send|share|transfer|order|checkout|payment|purchase|submit|authorize|approve|(?<!p)reset|revoke|token|password|download|publish|deploy|launch|upload|支付|购买|订单|下单|提交|删除|注销|退出|发送|确认|转账|授权|订阅|下载|上传|投放|发布|登录|密码|验证码/i;
const risky=value=>{try{return danger.test(decodeURIComponent(value));}catch{return true;}};
const reject=code=>{throw Error(code);};
const errors=new Map(Object.entries({
  ONBOARDING:'请在 ego(lite) 欢迎窗口完成初始设置，随后点「检测 ego(lite)」。',
  ACCESS_REVOKED:'无法核实所选 Profile 或工作区已由你接管，请重新检测并选择。',
  CLI_DENIED:'macOS 拒绝启动或连接 ego-browser。请检查系统弹窗及应用权限。',
  CLI_START:'已定位 ego-browser，但无法启动它。请检查浏览器更新是否完成。',
  CLI_CONNECT:'ego-browser 无法连接浏览器。请先在本机打开 ego(lite)，等窗口加载完再试。',
  CLI_TIMEOUT:'等待 ego-browser 响应超时。请检查浏览器是否有待处理的提示，再重试。',
  CLI_AWAIT:'ego-browser 未识别脚本中的 await。请反馈此错误码和 Codex Devices 版本。',
  CLI_SYNTAX:'ego-browser 无法解析脚本。请反馈此错误码和 Codex Devices 版本。',
  CLI_REFERENCE:'ego-browser 执行脚本时缺少需要的变量。请反馈此错误码和 Codex Devices 版本。',
  CLI_EXIT:'ego-browser 异常退出。请确认能在本机打开浏览器并完成初始设置。',
  CLI_NO_REPLY:'ego-browser 已退出，但没有返回检测结果。请检查本机浏览器窗口。',
  CLI_FORMAT:'ego-browser 返回的数据不完整或格式异常。',
  NO_SPACES:'当前 ego-browser 缺少专用工作区接口。请更新 ego(lite) 后再试。',
  NO_PROFILES:'当前 ego-browser 缺少 Profile 查询接口。请更新 ego(lite) 后再试。',
  PROFILE_QUERY:'已连接 ego-browser，但 Profile 查询失败。请确认有已打开的普通浏览器窗口。',
  PROFILE_EMPTY:'浏览器没有返回可用 Profile。请先在 ego(lite) 中创建或打开一个普通 Profile。',
  PROFILE_FORMAT:'Profile 列表缺少有效名称或唯一标识，无法确定共享对象。'
}));
function connectionError(error){
  const message=errors.get(error.message);
  return Error(message?message+' ['+error.message+']':'ego(lite) 未能完成请求。请检查本机浏览器窗口。[EGO_UNAVAILABLE]');
}
export async function readProfiles(signal,run=runner()){
  try{
    let response;
    try{response=await run({op:'profiles'},signal);}
    catch(error){
      if(!['CLI_TIMEOUT','CLI_CONNECT','CLI_NO_REPLY','CLI_EXIT','PROFILE_QUERY'].includes(error.message))throw error;
      await delay(1200,undefined,{signal});
      response=await run({op:'profiles'},signal,{retry:true});
    }
    const {items}=response;
    if(!Array.isArray(items)||items.some(p=>typeof p?.id!=='string'||!p.id||typeof p.name!=='string'))throw Error('PROFILE_FORMAT');
    if(!items.length)throw Error('PROFILE_EMPTY');
    return items.map(({id,name,isDefault})=>({id,name,isDefault:!!isDefault}));
  }catch(e){throw connectionError(e);}
}

export function localPorts(value){
  if(!Array.isArray(value)||value.length>8||value.some(p=>!Number.isInteger(p)||p<1024||p>65535||
    [27861,27862].includes(p)||(p>=25935&&p<=25949)||(p>=27961&&p<=27976)))
    throw Error('请填写最多 8 个 1024 到 65535 之间的端口，避开网关和设备端口。');
  return [...new Set(value)];
}

export function controller(run,context){
  const tabs=new Map();
  return async (action,signal,confirm)=>{
    const {op,tab,url,dy,ref,text}=action;
    if(action.kind!=='browser'||!['tabs','open','focus','navigate','reload','scroll','snapshot','click','fill'].includes(op))reject('OUT_OF_SCOPE');
    if(!['tabs','open'].includes(op)&&(!Number.isSafeInteger(tab)||tab<1))reject('TAB_UNAVAILABLE');
    const input={...context,op,tab};
    if(op==='open'||op==='navigate'){
      if(typeof url!=='string'||url.length>2048||!/^https?:\/\//i.test(url))reject('OUT_OF_SCOPE');
      input.url=url;
      if(risky(url))await confirm({path:url,action:{op}});
    }
    if(op==='scroll'){
      if(!Number.isInteger(dy)||!dy||Math.abs(dy)>5000)reject('OUT_OF_SCOPE');
      input.action={dy};
    }
    if(op==='fill'||op==='click'){
      input.ref=tabs.get(tab)?.get(ref);
      if(!input.ref)reject('REFRESH_SNAPSHOT');
      if(op==='fill'&&(typeof text!=='string'||text.length>1000))reject('OUT_OF_SCOPE');
      const info=await run(input,signal);
      const sensitive=info.submit||risky([info.label,info.context,info.href,info.formAction].join(' '));
      if(!info.simple||sensitive){
        await confirm({routine:!sensitive,path:info.site,control:{role:op==='click'?'网页控件':'输入框或选项',label:info.label},
          action:{op,to:info.href||undefined,text:op==='fill'?text:undefined}});
      }
      signal.throwIfAborted();
      input.commit=true;
      if(op==='fill')input.action={text};
    }
    if(!['tabs','open','focus'].includes(op))tabs.delete(tab);
    const result=await run(input,signal);
    if(op!=='snapshot')return result;
    const {controls,stamp,url:location,site,title,text:body}=result;
    const refs=new Map(),version=randomUUID();
    const elements=controls.map(({index,signature,tag,kind,label,options,checked,type},i)=>{
      const key=version+':'+i;
      refs.set(key,{index,signature,stamp,url:location});
      return {ref:key,tag,kind,label,type,options,checked};
    });
    tabs.set(tab,refs);
    return {tab,site,title,text:body,elements};
  };
}

// Keep polling during local execution and consent. Never replay a mutation
// after cancellation, an expired request, or a broken connection.
export async function shareEgo({port,code,name,profileId,ports=[],lease,signal,approve,onReady,run=runner(),interval=600}){
  const context=lease?.context??{name:'Codex '+randomUUID().slice(0,12),profileId,ports:localPorts(ports)};
  try{
    if(context.profileId!==profileId)throw Error('ACCESS_REVOKED');
    if(!context.space)context.space=(await run({...context,op:'start'},signal)).space;
    if(!Number.isSafeInteger(context.space))throw Error();
  }catch(e){throw connectionError(e);}
  const release=()=>run({...context,op:'release'},AbortSignal.timeout(5000)).catch(()=>{});
  if(lease&&!signal.aborted)Object.assign(lease,{context,release});
  const execute=controller(run,context);
  let key,pending;
  try{
    try{
      const check=await run({...context,op:'check'},signal);
      if(check.ready!==true)throw Error();
    }catch(e){throw connectionError(e);}
    signal.throwIfAborted();
    ({key}=await post(port,'/pair',{name,engine:'ego',scope:'all'},code,signal,'ego'));
    signal.throwIfAborted();
    const call=(route,data={},sig=signal)=>post(port,route,data,key,sig,'ego');
    onReady(context.name);
    while(!signal.aborted){
      const msg=await call('/poll');
      if(pending&&pending.id!==msg.id){pending.abort.abort();pending=null;}
      if(msg.action){
        const {id,action,remaining}=msg;
        const job={id,abort:new AbortController()};
        pending=job;
        const expires=Date.now()+remaining;
        const active=AbortSignal.any([signal,job.abort.signal,AbortSignal.timeout(Math.max(1,remaining-600))]);
        const confirm=async request=>{
          if(!await approve({...request,remaining:expires-Date.now()},active))reject('DECLINED');
          active.throwIfAborted();
          const current=await call('/poll',{},active);
          if(current.id!==id||current.remaining<2000)reject('DECLINED');
        };
        void execute(action,active,confirm).then(result=>{job.reply={id,ok:true,result};},error=>{
          const reason=['DECLINED','REFRESH_SNAPSHOT','OUT_OF_SCOPE','TAB_UNAVAILABLE','ACCESS_REVOKED'].includes(error.message)?error.message:'EGO_UNAVAILABLE';
          job.reply={id,ok:false,reason};
        });
      }
      if(pending?.reply){
        const reply=pending.reply;
        pending.abort.abort();
        pending=null;
        await call('/result',reply);
        if(reply.reason==='ACCESS_REVOKED')throw Error('专用工作区已关闭、切换或由你接管。请重新开始共享。');
      }
      await delay(interval,undefined,{signal});
    }
  }finally{
    pending?.abort.abort();
    if(key)await post(port,'/stop',{},key,AbortSignal.timeout(1200),'ego').catch(()=>{});
    if(lease?.context!==context)await release();
  }
}
