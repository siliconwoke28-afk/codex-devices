import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const win=process.platform==='win32';
const spec={
  trae:{name:'traecli',args:['--permission-mode','default','acp','serve']},
  dsh:{name:'dsh',args:['--profile','acp']}
};
function identity(file){
  const s=fs.statSync(file,{bigint:true});
  if(!s.isFile())throw Error('CLI_MISSING');
  fs.accessSync(file,fs.constants.X_OK);
  return [fs.realpathSync.native(file),s.dev,s.ino,s.size,s.mtimeNs].join('|');
}
export function localCli(provider,selected,env=process.env){
  if(!Object.hasOwn(spec,provider))throw Error('CLI_MISSING');
  const {name,args}=spec[provider];
  const home=os.homedir();
  const install=provider==='trae'?[env.TRAECLI_INSTALL_DIR,env.XDG_BIN_HOME,env.TRAEX_INSTALL_DIR]:[];
  const dirs=[...install,...(env.PATH||'').split(path.delimiter),path.join(home,'.local','bin'),path.join(home,'.trae','bin'),
    path.join(home,'.traecli','bin'),path.join(home,'.dsh','bin'),...(win?[
      env.APPDATA&&path.join(env.APPDATA,'npm'),env.LOCALAPPDATA&&path.join(env.LOCALAPPDATA,'Programs','TraeCLI','bin'),
      env.LOCALAPPDATA&&path.join(env.LOCALAPPDATA,'Programs','DeepSeek Harness','bin')
    ]:['/usr/local/bin','/opt/homebrew/bin',path.join(home,'.npm-global','bin'),path.join(home,'bin')])].filter(p=>p&&path.isAbsolute(p));
  const aliases=provider==='trae'?[name,'trae-cli','traex']:[name];
  const names=win?aliases.flatMap(n=>[n+'.exe',n+'.cmd']):aliases;
  const options=selected?[selected]:dirs.flatMap(dir=>names.map(f=>path.join(dir,f)));
  for(const file of options){
    if(typeof file!=='string'||!path.isAbsolute(file)||!names.includes(path.basename(file).toLowerCase())||
       /[\r\n\0]/.test(file)||file.startsWith('\\\\')||file.startsWith('//'))continue;
    try{
      const original=identity(file);
      // Windows npm and Desktop installers can provide a .cmd shim. Only the
      // pinned local path and constant switches reach cmd. All text uses stdin.
      const cmd=win&&/\.cmd$/i.test(file);
      if(cmd&&/[%"!&|<>^]/.test(file))continue;
      const bin=cmd?path.join(process.env.SystemRoot||'C:\\Windows','System32','cmd.exe'):file;
      const system=cmd?identity(bin):null;
      const argv=cmd?['/d','/q','/v:off','/s','/c','""'+file+'" '+args.join(' ')+'"']:args;
      const search=[path.dirname(file),...dirs].join(path.delimiter);
      return {file,start(cwd){
        if(identity(file)!==original||cmd&&identity(bin)!==system)throw Error('CLI_CHANGED');
        const environment={...env};
        for(const k of Object.keys(environment))if(/^(?:PATH|NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|CODEX_DEVICES_DIR)$/i.test(k))delete environment[k];
        environment.PATH=search;
        return spawn(bin,argv,{cwd,env:environment,stdio:['pipe','pipe','ignore'],windowsHide:true,
          windowsVerbatimArguments:cmd,shell:false});
      }};
    }catch{}
  }
  throw Error(selected?'CLI_SELECTION':'CLI_MISSING');
}

function connection(child){
  let next=0,buffer='',closed=false,session,turn,canClose=false;
  const pending=new Map();
  const transmit=fields=>{
    if(closed||!child.stdin.writable)throw Error('ACP_EXIT');
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',...fields})+'\n');
  };
  function close(reason='ACP_EXIT'){
    if(closed)return;
    closed=true;
    for(const p of pending.values())p.reject(Error(reason));
    pending.clear();
    child.stdin.end();
    const timer=setTimeout(()=>{
      if(child.exitCode===null&&child.signalCode===null)child.kill();
    },1200).unref();
    child.once('exit',()=>clearTimeout(timer));
  }
  function rpc(method,params,signal,timeout=30000){
    return new Promise((resolve,reject)=>{
      signal.throwIfAborted();
      const id=++next;
      const finish=(fn,value)=>{
        clearTimeout(timer);
        signal.removeEventListener('abort',abort);
        pending.delete(id);
        fn(value);
      };
      const abort=()=>{
        if(method==='session/prompt')try{transmit({method:'session/cancel',params:{sessionId:session}});}catch{}
        finish(reject,Error('CANCELLED'));
      };
      const timer=setTimeout(()=>finish(reject,Error('ACP_TIMEOUT')),timeout);
      signal.addEventListener('abort',abort,{once:true});
      pending.set(id,{resolve:value=>finish(resolve,value),reject:e=>finish(reject,e)});
      try{transmit({id,method,params});}catch(e){finish(reject,e);}
    });
  }
  async function requested({method,id,params}){
    if(method!=='session/request_permission'){
      transmit({id,error:{code:-32601,message:'Unsupported client method'}});
      return;
    }
    const target=turn;
    const options=Array.isArray(params?.options)?params.options:[];
    const once=options.find(o=>o?.kind==='allow_once'&&typeof o.optionId==='string');
    let outcome={outcome:'cancelled'};
    if(once&&target&&params.toolCall&&typeof params.toolCall==='object'&&Object.keys(params.toolCall).length&&params.sessionId===session&&!target.signal.aborted&&target.permission){
      const detail=JSON.stringify(params.toolCall||{},null,2);
      if(detail.length<=8000&&await target.permission(detail,target.signal).catch(()=>false)&&turn===target&&!target.signal.aborted)
        outcome={outcome:'selected',optionId:once.optionId};
    }
    if(target&&outcome.outcome==='cancelled')target.denied=true;
    if(!closed)transmit({id,result:{outcome}});
  }
  function processMessage(msg){
    if(!msg||msg.jsonrpc!=='2.0')throw Error();
    if(msg.method){
      if(msg.id!==undefined){void requested(msg).catch(()=>close('ACP_PROTOCOL'));return;}
      if(msg.method!=='session/update'||!turn||msg.params?.sessionId!==session)return;
      const u=msg.params.update;
      if(u?.sessionUpdate==='agent_message_chunk'&&u.content?.type==='text'&&typeof u.content.text==='string'){
        if(turn.text.length+u.content.text.length>32000){close('REPLY_TOO_LARGE');return;}
        turn.text+=u.content.text;
        turn.progress('正在回复 · '+turn.text.length+' 字符');
      }else if(u?.sessionUpdate==='tool_call')turn.progress('正在调用工具');
      return;
    }
    const p=pending.get(msg.id);
    if(!p)return;
    if(msg.error)p.reject(Error(msg.error.code===-32000?'ACP_AUTH':'ACP_REQUEST'));
    else if(msg.result!==undefined)p.resolve(msg.result);
    else p.reject(Error('ACP_PROTOCOL'));
  }
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',part=>{
    if(closed)return;
    buffer+=part;
    try{
      while(buffer.includes('\n')){
        const i=buffer.indexOf('\n');
        if(i>2097152)throw Error();
        const line=buffer.slice(0,i).trim();
        buffer=buffer.slice(i+1);
        if(line)processMessage(JSON.parse(line));
        if(closed)return;
      }
      if(buffer.length>2097152)throw Error();
    }catch{close('ACP_PROTOCOL');}
  });
  for(const emitter of [child,child.stdin,child.stdout])emitter.on('error',()=>close());
  child.once('close',()=>close());
  child.stdout.once('end',()=>close());
  return {
    get closed(){return closed;},
    async initialize(signal){
      const response=await rpc('initialize',{protocolVersion:1,clientCapabilities:{fs:{},terminal:false},
        clientInfo:{name:'codex-devices',version:'1.2.0'}},signal);
      if(response?.protocolVersion!==1)throw Error('ACP_PROTOCOL');
      canClose=!!response.agentCapabilities?.sessionCapabilities?.close;
    },
    async prompt({cwd,prompt,signal,progress,permission,check}){
      if(!session){
        const opened=await rpc('session/new',{cwd,mcpServers:[]},signal,60000);
        if(!opened||typeof opened.sessionId!=='string'||!opened.sessionId)throw Error('ACP_PROTOCOL');
        session=opened.sessionId;
      }
      await check?.();
      turn={text:'',signal,progress,permission,denied:false};
      try{
        const result=await rpc('session/prompt',{sessionId:session,prompt:[{type:'text',text:prompt}]},signal,30*60000);
        if(result?.stopReason!=='end_turn')throw Error(result?.stopReason==='cancelled'?'CANCELLED':'ACP_INCOMPLETE');
        if(!turn.text.trim()||!turn.text.isWellFormed())throw Error(turn.denied?'TOOL_DECLINED':'ACP_EMPTY');
        return turn.text;
      }finally{turn=null;}
    },
    stop(){
      if(canClose&&session&&!turn&&!closed)try{transmit({id:++next,method:'session/close',params:{sessionId:session}});}catch{}
      close();
    }
  };
}

// Each independent task gets a fresh child. Only an explicit reference to
// this worker's last completed turn can reuse its in-memory session.
export function acpAgent({cli,cwd,verify=()=>{}}){
  let current,last;
  function stop(){
    current?.stop();
    current=last=undefined;
  }
  async function connect(signal){
    stop();
    signal.throwIfAborted();
    verify();
    const active=current=connection(cli.start(cwd));
    try{await active.initialize(signal);}catch(error){stop();throw error;}
  }
  return {
    ready:connect,stop,
    async run({message,signal,progress=()=>{},permission,check}){
      try{
        signal.throwIfAborted();
        verify();
        if(message.replyTo){
          if(last!==message.replyTo||!current||current.closed)throw Error('CANNOT_CONTINUE');
        }else if(last||!current||current.closed)await connect(signal);
        verify();
        progress('已连接，正在处理');
        const text=await current.prompt({cwd,prompt:message.prompt,signal,progress,permission,check});
        signal.throwIfAborted();
        last=message.id;
        return text;
      }catch(e){stop();throw e;}
    }
  };
}
