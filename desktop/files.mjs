import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {parts,validateDesktop} from './schema.mjs';

const safe=ok=>{if(!ok) throw Error('Path unavailable or changed');};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const size=32768;
function appPin(root,s) {
  if(process.platform==='darwin') {
    const dir=path.join(root,'Contents','MacOS');
    safe(inspect(dir).isDirectory());
    return fs.readdirSync(dir).sort().map(name=>{
      const file=inspect(path.join(dir,name));
      return [name,identity(file),file.mtimeNs,file.size].join(':');
    }).join('|');
  }
  return [s.size,s.mtimeNs].join(':');
}
const identity=stat=>[stat.dev,stat.ino,stat.birthtimeNs].join(':');
function inspect(file,missing=false) {
  const s=fs.lstatSync(file,{bigint:true,throwIfNoEntry:!missing});
  if(!s) return null;
  safe(!s.isSymbolicLink() && (s.isDirectory() || s.isFile() && s.nlink===1n));
  safe(fs.realpathSync.native(file)===file);
  return s;
}
const winBlender=root=>process.platform==='win32'&&/^blender\.exe$/i.test(path.basename(root));
const macBlender=root=>process.platform==='darwin'&&/^blender\.app$/i.test(path.basename(root))&&
  inspect(path.join(root,'Contents','MacOS','Blender')).isFile();
export function grantLocal(input,kind,write=false) {
  safe(path.isAbsolute(input) && !input.startsWith('\\\\') && !input.startsWith('//'));
  const root=fs.realpathSync.native(input);
  safe(root!==path.parse(root).root && !root.startsWith('\\\\'));
  const s=inspect(root);
  if(kind==='folder') safe(s.isDirectory() && typeof write==='boolean');
  else safe(['app','blender'].includes(kind) && (process.platform==='win32' && s.isFile() && /\.exe$/i.test(root) ||
      process.platform==='darwin' && s.isDirectory() && /\.app$/i.test(root)));
  if(kind==='blender')safe(winBlender(root)||macBlender(root));
  const grant={id:randomUUID(),kind,label:path.basename(root),...(kind==='folder'?{write}:{})};
  return {root,grant,pin:identity(s),app:kind!=='folder'?appPin(root,s):undefined};
}
export function checkRoot(local) {
  const stat=inspect(local.root);
  safe(identity(stat)===local.pin);
  if(local.app!==undefined) safe(appPin(local.root,stat)===local.app);
}

export function resolve(local,name,missing=false) {
  checkRoot(local);
  let file=local.root;
  const items=parts(name,true);
  let stat=inspect(file);
  const volume=stat.dev;
  for(const [i,segment] of items.entries()) {
    safe(stat.isDirectory());
    file=path.join(file,segment);
    safe(file.startsWith(local.root+path.sep));
    stat=inspect(file,missing && i===items.length-1);
    if(stat) safe(stat.dev===volume);
  }
  return {file,stat};
}

function read(file,stat,offset,encoding) {
  safe(stat.isFile() && BigInt(offset)<=stat.size);
  const fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const actual=fs.fstatSync(fd,{bigint:true});
    safe(actual.nlink===1n && identity(actual)===identity(stat));
    const data=Buffer.alloc(size);
    let n=fs.readSync(fd,data,0,size,offset);
    const total=Number(actual.size);
    let text;
    if(encoding==='base64') text=data.toString('base64',0,n);
    else {
      const decoder=new TextDecoder('utf8',{fatal:true,ignoreBOM:true});
      for(let trim=0;trim<=3;trim++) {
        try { text=decoder.decode(data.subarray(0,n-trim)); n-=trim; break; }
        catch { if(trim===3 || offset+n>=total) throw Error('Use base64 for binary data'); }
      }
    }
    return {text,bytes:total,next:offset+n<total?offset+n:null,
      ...(offset===0 && n===total?{revision:hash(data.subarray(0,n))}:{})};
  } finally {fs.closeSync(fd);}
}

function list(file,stat,offset) {
  safe(stat.isDirectory());
  const entries=fs.readdirSync(file,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name));
  const page=entries.slice(offset,offset+80).map(e=>({name:e.name,
    type:e.isSymbolicLink()?'blocked':e.isDirectory()?'folder':e.isFile()?'file':'blocked'}));
  return {entries:page,next:offset+page.length<entries.length?offset+page.length:null};
}

export function files(local,a) {
  validateDesktop(a,[local.grant]);
  safe(a.kind==='files');
  const {file,stat}=resolve(local,a.path,a.op==='write'||a.op==='mkdir');
  const offset=a.offset??0;
  if(a.op==='list') return list(file,stat,offset);
  if(a.op==='read') return read(file,stat,offset,a.encoding);
  if(a.op==='mkdir') {
    safe(!stat);
    fs.mkdirSync(file,{mode:0o700});
  } else if(a.op==='write') {
    const bytes=Buffer.from(a.text,a.encoding||'utf8');
    const matches=()=>{
      const now=resolve(local,a.path,true);
      if(!stat) return !now.stat && a.revision===undefined;
      return now.stat && identity(now.stat)===identity(stat) && stat.size<=BigInt(size) &&
        a.revision && read(file,now.stat,0,'base64').revision===a.revision;
    };
    safe(matches());
    const temp=path.join(path.dirname(file),'.device-write-'+randomUUID());
    const fd=fs.openSync(temp,'wx',0o600);
    try {
      try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}
      finally {fs.closeSync(fd);}
      safe(matches());
      if(stat) {
        if(process.platform!=='win32') fs.chmodSync(temp,Number(stat.mode & 0o777n));
        fs.renameSync(temp,file);
      } else fs.linkSync(temp,file);
    } finally {
      if(fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    return {bytes:bytes.length,revision:hash(bytes)};
  } else {
    const to=a.op==='trash'?path.posix.join(path.posix.dirname(a.path),'.device-trash-'+randomUUID()):a.to;
    const dest=resolve(local,to,true);
    safe(!dest.stat && !dest.file.startsWith(file+path.sep));
    if(a.op==='copy') {
      safe(stat.isFile());
      fs.copyFileSync(file,dest.file,fs.constants.COPYFILE_EXCL);
    } else fs.renameSync(file,dest.file);
    return {path:to};
  }
  return {path:a.path};
}
