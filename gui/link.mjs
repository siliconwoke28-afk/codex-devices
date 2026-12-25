import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,createHmac} from 'node:crypto';
import {execFile} from 'node:child_process';

const address='127.0.0.1:27862';
const random=()=>randomBytes(32).toString('hex');
const sign=(key,data)=>createHmac('sha256',key).update(data).digest('hex');
const page='<!doctype html><meta charset="utf-8"><title>Codex Devices</title><h2>正在连接 Codex Devices</h2><p>如果没有弹出授权窗口，请加载 0.4.0 版扩展，再刷新此页。可在应用里取消连接。</p>';
const launch=url=>new Promise((resolve,reject)=>execFile('/usr/bin/open',['-a','Google Chrome',url],error=>error?reject(error):resolve()));

// Only open while the user is waiting for a browser pairing. The saved secret
// stays on this computer. A new challenge is required on every explicit start.
export function browserLink(dir,open=launch){
  const file=path.join(dir,'browser-link.json');
  const load=()=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
  const identity=({target,relay,pub})=>JSON.stringify([target,relay,pub]);
  return {
    forget(){fs.rmSync(file,{force:true});},
    saved(host){
      const item=load();
      return item?.host===identity(host)?{scope:item.scope,sites:item.sites}:null;
    },
    async start({host,scope,name,code,signal}){
      signal.throwIfAborted();
      const nonce=random();
      const server=http.createServer(async(req,res)=>{
        const send=(value,status=200,type='application/json')=>{
          res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
            'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff'});
          res.end(type==='text/html'?value:JSON.stringify(value));
        };
        const deny=()=>send({},403);
        if(req.headers.host!==address||signal.aborted)return deny();
        if(req.method==='GET'&&req.url==='/start')return send(page,200,'text/html');
        const origin=req.headers.origin;
        if(req.method!=='POST'||!/^chrome-extension:\/\/[a-p]{32}$/.test(origin||'')||
          req.headers['content-type']!=='application/json')return deny();
        try{
          let raw='';
          for await(const part of req){raw+=part;if(raw.length>12000)return deny();}
          const data=JSON.parse(raw);
          if(signal.aborted)return deny();
          const prior=load();
          const bound=prior?.host===identity(host)&&prior.origin===origin&&prior.scope===scope;
          if(req.url==='/challenge')return send({nonce,scope,name,saved:bound});
          if(data.nonce!==nonce||data.scope!==scope)return deny();
          if(req.url==='/remember'&&req.headers.authorization==='Bearer '+code){
            const sites=data.sites;
            if(!Array.isArray(sites)||sites.length>20||(scope==='sites')!==!!sites.length||
              sites.some(s=>typeof s!=='string'||s.length>300||new URL(s).origin!==s||!/^https?:/.test(s)))return deny();
            const secret=random();
            const tmp=file+'.'+random();
            fs.writeFileSync(tmp,JSON.stringify({host:identity(host),origin,scope,sites,secret}),{flag:'wx',mode:0o600});
            fs.renameSync(tmp,file);
            return send({secret});
          }
          if(req.url==='/resume'&&bound&&typeof data.client==='string'&&data.proof===sign(prior.secret,'start:'+nonce+':'+scope+':'+data.client)){
            return send({code,proof:sign(prior.secret,'pair:'+nonce+':'+code+':'+data.client)});
          }
          deny();
        }catch{deny();}
      });
      server.requestTimeout=5000;
      await new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(27862,'127.0.0.1',resolve);
      });
      const close=()=>{server.close();server.closeAllConnections();};
      if(signal.aborted){close();return;}
      signal.addEventListener('abort',close,{once:true});
      await open('http://'+address+'/start');
    }
  };
}
