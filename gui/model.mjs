import {serveAgent,diagnostic} from './agent-worker.mjs';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {grantLocal,checkRoot} from '../desktop/files.mjs';
import {validateGrants} from '../desktop/schema.mjs';
import {share} from '../desktop/session.mjs';
import {tunnel,validateTarget} from '../desktop/tunnel.mjs';
import {localPorts,readProfiles,shareEgo} from './ego.mjs';

const idle=()=>({phase:'idle',message:''});
const identity=({target,relay,pub})=>createHash('sha256').update(JSON.stringify([target,relay,pub])).digest('hex');
const canTrust=item=>['app','blender'].includes(item.grant.kind)||item.grant.write===true;
const slot=n=>Number.isInteger(n)&&n>0&&n<=16;
const validName=s=>typeof s==='string'&&/^[\p{L}\p{N} _.-]{1,32}$/u.test(s)&&s.trim();
const mac=process.platform==='darwin';
export class Devices {
  locals=[];
  jobs={};
  workers={};
  sleeping=false;
  locked=false;
  retry={};
  desktop=idle();
  browser=idle();
  settings={name:mac?'我的 Mac':'我的电脑',target:'',desktopSlot:mac?3:4,browserSlot:mac?1:2,remember:false,
    background:false,keepLocked:false,reconnect:false};
  scope='single';
  engine='ego';
  profileId='';
  profiles=[];
  egoAccess={ports:[],always:false};
  constructor({file,config,update,open,link,connect=tunnel,session=share,detect=readProfiles,egoSession=shareEgo}) {
    Object.assign(this,{file,config,update,open,link,connect,session,detect,egoSession});
    if(fs.existsSync(file)) {
      try {
        const {settings,items,scope,engine,profileId,host,egoAccess}=JSON.parse(fs.readFileSync(file,'utf8'));
        this.engine=engine==='ego'?'ego':'chrome';
        if(typeof profileId==='string')this.profileId=profileId;
        if(['sites','all'].includes(scope))this.scope=scope;
        this.configure(settings,false);
        const same=host===identity(this.host());
        if(same&&this.profileId&&egoAccess){
          try{this.egoAccess={ports:localPorts(egoAccess.ports),always:egoAccess.always===true};}
          catch{this.browser.message='本机网页权限已重置，请重新设置。';}
        }
        if(!same&&host)this.settings.keepLocked=this.settings.reconnect=false;
        for(const item of items.slice(0,16)) {
          if(!this.settings.remember&&item.always!==true)continue;
          try {
            const local=grantLocal(item.path,item.kind,item.write===true);
            if(local.root!==item.path||local.pin!==item.pin||local.app!==item.app) throw Error();
            local.always=same&&item.always===true&&canTrust(local);
            if(item.always&&!same)this.desktop.message='服务器已更换，原有的始终允许已取消。';
            this.locals.push(local);
          } catch {this.desktop.message='部分项目已移动或更新，请重新添加。';}
        }
      } catch {this.desktop.message='未能读取上次选择，请重新设置。';}
    }
    if(config) this.settings.target=config.target;
  }
  state() {
    return {workers:Object.values(this.workers).map(job=>job.state),suspended:!!(this.locked||this.sleeping),settings:{...this.settings},pinned:!!this.config,desktop:this.desktop,render:this.render,browser:this.browser,scope:this.scope,
      saved:this.link?.saved(this.host()),
      engine:this.engine,profileId:this.profileId,profiles:this.profiles,detecting:!!this.detection,egoAccess:this.egoAccess,
      items:this.locals.map(l=>({...l.grant,path:l.root,always:!!l.always})),review:this.pending?.review};
  }
  host(){return this.config||{target:this.settings.target};}
  selectBrowser(op,value){
    if(this.jobs.browser||this.retry.browser||this.detection)throw Error('请先停止浏览器共享或等待检测完成。');
    if(op==='engine'&&['chrome','ego'].includes(value))this.engine=value;
    else if(op==='profile'&&this.profiles.some(p=>p.id===value)){
      if(this.profileId!==value)this.egoAccess={ports:[],always:false};
      this.profileId=value;
    }
    else throw Error('请重新检测浏览器。');
    this.browser=idle();
    this.save();
  }
  async scan(){
    if(this.detection||this.jobs.browser||this.retry.browser||this.engine!=='ego')return;
    const check=this.detection=new AbortController();
    this.browser=idle();
    this.profiles=[];
    this.update();
    try{
      const items=await this.detect(check.signal);
      if(check.signal.aborted)return;
      this.profiles=items;
      if(this.profileId&&!items.some(p=>p.id===this.profileId)){
        this.profileId='';
        this.egoAccess={ports:[],always:false};
        this.save();
      }
    }catch(e){
      if(!check.signal.aborted)this.browser.message=e.message;
    }finally{this.detection=null;this.update();}
  }
  choose(scope){
    if(this.jobs.browser||this.retry.browser||!['single','sites','all'].includes(scope))throw Error('请先停止浏览器共享。');
    this.scope=scope;
    this.save();
  }
  forget(){
    if(this.jobs.browser||this.retry.browser)throw Error('请先停止浏览器共享。');
    this.link?.forget();
    this.update();
  }
  save() {
    const items=this.locals.filter(item=>this.settings.remember||item.always).map(({root,pin,app,grant,always})=>({
      path:root,pin,app,kind:grant.kind,write:grant.write,always:always===true
    }));
    const tmp=this.file+'.'+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify({settings:this.settings,items,host:identity(this.host()),scope:this.scope,engine:this.engine,profileId:this.profileId,egoAccess:this.egoAccess}),{flag:'wx',mode:0o600});
    fs.renameSync(tmp,this.file);
    this.update();
  }
  configure(data,save=true) {
    if(this.ongoing()) throw Error('请先停止所有共享。');
    const {name,desktopSlot,browserSlot,remember}=data;
    const target=this.config?.target||data.target||'';
    if(target.length>200)throw Error('SSH 目标过长。');
    if(target)validateTarget(target,this.config?.relay);
    if(!validName(name)) throw Error('设备名请用 1 至 32 个汉字、字母、数字或空格。');
    if(!slot(desktopSlot)||!slot(browserSlot)||desktopSlot===browserSlot)throw Error('两个编号需在 1 到 16 之间，且不能相同。');
    const changed=save&&!!this.settings.target&&this.settings.target!==target;
    if(changed)this.clearTrust();
    this.settings={name:name.trim(),target,desktopSlot,browserSlot,remember:remember===true,
      background:data.background===true,keepLocked:!changed&&data.keepLocked===true,reconnect:!changed&&data.reconnect===true};
    if(save)this.save();
  }
  ongoing(){return !!(Object.keys(this.workers).length||this.jobs.desktop||this.jobs.browser||this.retry.desktop||this.retry.browser);}
  clearTrust(){
    this.egoAccess={ports:[],always:false};
    for(const item of this.locals)item.always=false;
    this.settings.keepLocked=this.settings.reconnect=false;
  }
  replaceHost(config){
    if(this.ongoing())throw Error('请先停止所有共享。');
    if(identity(this.host())!==identity(config))this.clearTrust();
    this.config=config;
    this.configure({...this.settings,target:config.target});
  }
  setEgoAccess({profileId,target,ports,always}){
    if(this.jobs.browser||this.retry.browser||this.detection||this.engine!=='ego'||this.sleeping||this.locked||
       !target||target!==this.settings.target||profileId!==this.profileId||!this.profiles.some(p=>p.id===profileId)||
       typeof always!=='boolean')throw Error('请停止浏览器共享，核对服务器和 Profile 后重试。');
    const old=this.egoAccess;
    this.egoAccess={ports:localPorts(ports),always};
    try{this.save();}catch(error){this.egoAccess=old;throw error;}
  }
  trust(id,enabled){
    const item=this.locals.find(l=>l.grant.id===id);
    if(!item||!canTrust(item)||!this.settings.target||typeof enabled!=='boolean')throw Error('请先配置服务器并核对授权项目。');
    if(enabled){
      if(this.locked||this.sleeping)throw Error('请先解锁电脑。');
      checkRoot(item);
    }
    const old=item.always;
    item.always=enabled;
    try {this.save();} catch(error){item.always=old;throw error;}
    if(!enabled&&(this.jobs.desktop||this.retry.desktop))this.stop('desktop','已撤销始终允许。请重新开启本机共享。');
  }
  edit(op,{id,root,kind}={}) {
    if(this.jobs.desktop||this.retry.desktop) throw Error('请先停止本机共享，再修改授权。');
    const current=this.locals.find(l=>l.grant.id===id);
    if(op==='add') {
      if(kind==='blender'&&this.locals.some(l=>l.grant.kind==='blender'))throw Error('只可选择一个 Blender。');
      if(!['folder','app','blender'].includes(kind)||this.locals.length>=16)throw Error('最多可添加 16 项。');
      const item=grantLocal(root,kind,false);
      if(this.locals.some(l=>l.root===item.root)) throw Error('已经添加了这个项目。');
      validateGrants([item.grant]);
      this.locals.push(item);
    }else if(op==='remove'&&current)this.locals.splice(this.locals.indexOf(current),1);
    else if(op==='toggle'&&current?.grant.kind==='folder'){
      current.grant.write=!current.grant.write;
      current.always=false;
    }
    else throw Error('项目已变化，请重试。');
    this.desktop=idle();
    this.save();
  }
  approve({path,action,control,remaining,routine},signal,type='desktop') {
    if(signal.aborted||(!this.jobs[type]&&!this.workers[type])||this.sleeping)return Promise.resolve(false);
    const item=type==='desktop'&&this.locals.find(l=>l.root===path&&canTrust(l));
    if(item?.always)return Promise.resolve(true);
    if(type==='browser'&&this.engine==='ego'&&routine===true&&this.egoAccess.always)return Promise.resolve(true);
    if(this.pending||this.locked)return Promise.resolve(false);
    const {op,path:relative,to,text,encoding,revision}=action;
    const ttl=Math.min(action.kind==='agent'?120000:30000,remaining-(action.kind==='app'?11000:3000));
    if(!(ttl>0))return Promise.resolve(false);
    const review={id:randomUUID(),path,op,relative,to,text,encoding,replace:!!revision,control,until:Date.now()+ttl,
      persist:item?item.grant.kind:undefined};
    return new Promise(resolve=>{
      const cancel=()=>this.answer(review.id,false);
      const timer=setTimeout(cancel,ttl);
      signal.addEventListener('abort',cancel,{once:true});
      this.pending={review,type,item,signal,finish:yes=>{
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        resolve(yes===true&&!signal.aborted&&Date.now()<review.until);
      }};
      this.update();
      this.open();
    });
  }
  answer(id,yes,always=false) {
    if(!id||this.pending?.review.id!==id)return;
    const p=this.pending;
    if(always&&yes){
      if(!p.item||p.signal.aborted||Date.now()>=p.review.until||this.locked||this.sleeping||!this.jobs[p.type])return this.answer(id,false);
      this.trust(p.item.grant.id,true);
    }
    this.pending=null;
    p.finish(yes);
    this.update();
  }
  releaseSpace(){
    const lease=this.egoLease;
    this.egoLease=undefined;
    void lease?.release?.();
  }
  stop(type,message='',retrying=false) {
    const job=this.jobs[type];
    if(!job&&!this.retry[type])return;
    clearTimeout(this.retry[type]?.timer);
    delete this.retry[type];
    delete this.jobs[type];
    clearTimeout(job?.timer);
    job?.abort();
    if(type==='browser'&&!retrying)this.releaseSpace();
    if(type==='desktop')this.render=null;
    this[type]={phase:'idle',message};
    if(this.pending?.type===type)this.answer(this.pending.review.id,false);
    this.update();
  }
  stopAgent(provider){
    if(!Object.hasOwn(this.workers,provider))return;
    const job=this.workers[provider];
    delete this.workers[provider];
    job.abort();
    if(this.pending?.type===provider)this.answer(this.pending.review.id,false);
    this.update();
  }
  stopAgents(){for(const id of Object.keys(this.workers))this.stopAgent(id);}
  startAgent({provider,name,hours,agent,label,auto=false},serve=serveAgent){
    if(!['trae','workbuddy','dsh'].includes(provider)||this.workers[provider]||this.sleeping||this.locked||
      !this.settings.target||![1,24,168].includes(hours)||!validName(name))throw Error('请核对接单端、设备名称和有效期。');
    const job=this.workers[provider]=new AbortController();
    const notify=state=>{
      if(this.workers[provider]!==job)return;
      job.state={provider,name,label,auto,...state};this.update();
    };
    notify({phase:'connecting',note:'正在检查接单程序并连接主机…'});
    const approve=async({tool,text,continuing},signal)=>{
      if(job.signal.aborted||signal.aborted||this.locked||this.sleeping)return false;
      if(auto&&!tool)return true;
      return this.approve({path:label,remaining:123000,action:{kind:'agent',op:tool?'agentTool':continuing?'agentNext':'agentTask',text}},signal,provider);
    };
    void serve({host:this.host(),provider,name,hours,agent,approve,signal:job.signal,notify}).catch(e=>{
      if(!job.signal.aborted)notify({phase:'error',note:diagnostic(e)});
    }).finally(()=>{
      if(this.workers[provider]===job){
        job.abort();
        if(this.pending?.type===provider)this.answer(this.pending.review.id,false);
        if(job.state.phase!=='error')this.stopAgent(provider);
        else this.update();
      }
    });
  }
  stopAll(reason){this.stopAgents();this.detection?.abort();this.stop('desktop',reason);this.stop('browser',reason);}
  // Resume only an explicitly started native share. Never replay a command or an approval.
  schedule(type,attempt,reason){
    this.stop(type,'',true);
    const ticket=this.retry[type]={attempt,reason};
    this[type]={phase:'retrying',message:reason};
    this.update();
    this.arm(type,ticket);
  }
  arm(type,ticket){
    if(this.sleeping||(this.locked&&!this.settings.keepLocked)||ticket.timer)return;
    this[type].message=ticket.reason+' 正在重连（'+ticket.attempt+'/5）。';
    this.update();
    ticket.timer=setTimeout(()=>{
      if(this.retry[type]!==ticket)return;
      delete this.retry[type];
      void this.start(type,ticket.attempt).catch(()=>{
        if(type==='browser')this.releaseSpace();
        this[type]={phase:'idle',message:'原授权已变化，请核对后重新开始。'};
        this.update();
      });
    },Math.min(2000*2**(ticket.attempt-1),20000));
  }
  power(event){
    if(event==='close'){
      if(!this.settings.background)this.stopAll('窗口已关闭，共享已停止。');
      return;
    }
    if(event==='lock-screen'){
      this.locked=true;
      this.stopAgents();
      if(this.pending)this.answer(this.pending.review.id,false);
      if(!this.settings.keepLocked)this.stopAll('电脑已锁屏，共享已停止。');
      return;
    }
    if(event==='suspend'){
      this.sleeping=true;
      this.stopAgents();
      this.detection?.abort();
      for(const type of ['desktop','browser']){
        if(this.settings.reconnect&&(this[type].phase==='active'||this.retry[type]||this.jobs[type]?.recovering)&&
          (type==='desktop'||this.engine==='ego')){
          this.schedule(type,1,'电脑休眠，唤醒后恢复共享。');
        }else this.stop(type,'电脑已休眠，共享已停止。');
      }
      return;
    }
    if(event==='resume')this.sleeping=false;
    if(event==='unlock-screen')this.locked=false;
    for(const [type,ticket] of Object.entries(this.retry))this.arm(type,ticket);
  }
  async start(type,attempt=0) {
    if(!['desktop','browser'].includes(type)||this.jobs[type]||this.retry[type]||this.sleeping||
        (this.locked&&!this.settings.keepLocked))throw Error('共享状态已变化。');
    const browser=type==='browser';
    const ego=browser&&this.engine==='ego';
    if(ego&&(!this.profileId||!this.profiles.some(p=>p.id===this.profileId)))throw Error('请先检测并选择 ego(lite) 的专用 Profile。');
    const {name,target,desktopSlot,browserSlot}=this.settings;
    validateTarget(target,this.config?.relay);
    const locals=browser?[]:this.locals.map(item=>{
      checkRoot(item);
      return {...item,grant:{...item.grant,id:randomUUID()},refs:new Map()};
    });
    if(!browser)validateGrants(locals.map(l=>l.grant));
    const job=this.jobs[type]=new AbortController();
    job.recovering=attempt>0;
    const live=()=>this.jobs[type]===job&&!job.signal.aborted;
    const set=(phase,message='',extra={})=>{
      if(live()){this[type]={phase,message,...extra};this.update();}
    };
    let activeSince=0;
    const end=(msg,recoverable=false)=>{
      if(!live())return;
      const wasActive=this[type].phase==='active';
      if(recoverable&&this.settings.reconnect&&(!browser||ego)&&(wasActive||attempt)){
        const next=wasActive&&Date.now()-activeSince>=60000?1:attempt+1;
        if(next<=5)return this.schedule(type,next,'设备连接中断。');
        msg='重连未成功，请检查网络后重新开始共享。';
      }
      this.stop(type,msg);
    };
    const pairing=new AbortController();
    job.signal.addEventListener('abort',()=>pairing.abort(),{once:true});
    const paired=()=>{activeSince=Date.now();clearTimeout(job.timer);pairing.abort();set('active');};
    set('connecting',attempt?'正在恢复设备连接（'+attempt+'/5）。':'');
    try {
      const connection=await this.connect({browser,ego,target,slot:browser?browserSlot:desktopSlot,
        cwd:this.config?.dir,pin:!!this.config,relay:this.config?.relay,signal:job.signal,
        onPair:paired,onClose:end});
      if(!live())return;
      if(ego){
        this.egoLease??={};
        await this.egoSession({...connection,name,profileId:this.profileId,ports:this.egoAccess.ports,lease:this.egoLease,signal:job.signal,
          onReady:space=>{activeSince=Date.now();set('active','',{space});},
          approve:(data,signal)=>live()?this.approve(data,signal,'browser'):Promise.resolve(false)});
        end('');
        return;
      }
      if(browser) {
        if(this.browser.phase!=='active'){
          set('pairing','',{code:connection.code,until:Date.now()+300000});
          job.timer=setTimeout(()=>end('配对码已过期，请重新连接。'),300000);
          if(this.scope!=='single'&&this.link){
            try{
              await this.link.start({host:this.host(),scope:this.scope,name,code:connection.code,signal:pairing.signal});
            }catch(e){
              if(!pairing.signal.aborted){
                if(e.code==='EADDRINUSE')end('浏览器配对端口 27862 已被占用，请关闭另一个客户端后重试。');
                else set('pairing','未能自动打开 Chrome。请在浏览器中打开 http://127.0.0.1:27862/start', {code:connection.code,until:this.browser.until});
              }
            }
          }
        }
        return;
      }
      await this.session({...connection,name,locals,signal:job.signal,onReady:paired,
        notify:render=>{if(live()){this.render=render;this.update();}},
        approve:(data,signal)=>live()?this.approve(data,signal):Promise.resolve(false),
        log:line=>{
          if(!live())return;
          const msg=line.includes('APP_UNAVAILABLE')?'请检查应用是否已打开，以及系统辅助功能和自动化权限。':
            line.startsWith('未完成')?'请求未完成，请检查授权或重新发起。':line;
          set('active',msg);
        }});
      end('');
    }catch(e){
      const network=e.network||['ECONNREFUSED','ECONNRESET','EPIPE','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH'].includes(e.code);
      end(network?'设备网络连接中断。':e.message||'连接已断开。',network);
    }
  }
}
