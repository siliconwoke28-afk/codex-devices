import fs from 'node:fs';
import path from 'node:path';
import {crc32} from 'node:zlib';

// Only public connection metadata and the client files below go into the ZIP.
const [host,user,publicKey,destination]=process.argv.slice(2);
if (!/^[a-z0-9_][a-z0-9._-]*$/i.test(host||'') || !/^[a-z0-9_][a-z0-9_-]*$/i.test(user||'') ||
    !/^AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/.test(publicKey||'') || !destination) {
  throw Error('Expected SSH host, user, pinned ed25519 public key and output filename');
}
const root=import.meta.dirname;
const relay=path.join(root,'relay.mjs');
if(!/^[A-Za-z]:\\[a-zA-Z0-9._\\-]+$/.test(relay)) throw Error('Use a Windows host path without spaces or shell characters');
const read=file=>fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
const files=new Map();
for(const name of ['manifest.json','start.js','wake.js','browser.js','panel.js','panel.css','panel.html']) {
  files.set('extension/'+name,read('extension/'+name));
}
files.set('desktop.json',JSON.stringify({target:user+'@'+host,relay})+'\n');
for(const name of ['Desktop-Windows.cmd','Desktop-Mac.command','desktop/launch.mjs','desktop/files.mjs','desktop/apps.mjs',
  'desktop/session.mjs','desktop/render.mjs','desktop/render-schema.mjs','desktop/schema.mjs','desktop/tunnel.mjs','desktop/windows.ps1','desktop/mac.js']) {
  files.set(name,name.endsWith('.cmd')?read(name).replaceAll('\n','\r\n'):read(name));
}
files.set('host.pub','codex-devices ssh-ed25519 '+publicKey+'\n');
files.set('使用说明.txt',read('client/使用说明.txt'));
files.set('LICENSE',read('LICENSE'));
for(const name of ['Connect-Mac.command','Connect-Windows.cmd']) {
  const script=read('client/'+name).replaceAll('USER_VALUE',user).replaceAll('HOST_VALUE',host).replaceAll('RELAY_VALUE',relay);
  files.set(name,name.endsWith('.cmd')?script.replaceAll('\n','\r\n'):script);
}
// Stored entries with Unix executable bits so Archive Utility can launch .command files.
const chunks=[],dirs=[];
let offset=0;
for(const [name,body] of files){
  const f=Buffer.from(name),b=Buffer.from(body),l=Buffer.alloc(30),d=Buffer.alloc(46);
  const mode=name.endsWith('.command')?0o100755:0o100644;
  const dt=new Date();
  l.writeUInt32LE(0x04034b50); l.writeUInt16LE(20,4);l.writeUInt16LE(0x800,6);
  l.writeUInt16LE((dt.getHours()<<11)|(dt.getMinutes()<<5)|(dt.getSeconds()>>1),10);
  l.writeUInt16LE(((dt.getFullYear()-1980)<<9)|((dt.getMonth()+1)<<5)|dt.getDate(),12);
  l.writeUInt32LE(crc32(b),14);l.writeUInt32LE(b.length,18);l.writeUInt32LE(b.length,22);l.writeUInt16LE(f.length,26);
  d.writeUInt32LE(0x02014b50);d.writeUInt16LE(0x0314,4);l.copy(d,6,4,30);
  d.writeUInt32LE((mode*65536)>>>0,38);d.writeUInt32LE(offset,42);
  chunks.push(l,f,b);dirs.push(d,f);offset+=30+f.length+b.length;
}
const central=Buffer.concat(dirs);
const e=Buffer.alloc(22);
e.writeUInt32LE(0x06054b50);e.writeUInt16LE(files.size,8);e.writeUInt16LE(files.size,10);
e.writeUInt32LE(central.length,12);e.writeUInt32LE(offset,16);
fs.writeFileSync(destination,Buffer.concat([...chunks,central,e]),{mode:0o600,flag:'wx'});
