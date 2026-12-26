export const ops={
  files:['list','read','write','mkdir','copy','move','trash','restore'],
  app:['launch','focus','inspect','press','set','pressNamed','setNamed','close']
};
export const readonly=['list','read'];
const check=ok=>{if(!ok) throw Error('Invalid desktop request');};
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function validateGrants(grants) {
  check(Array.isArray(grants) && grants.length>0 && grants.length<=16);
  check(grants.filter(g=>g?.kind==='blender').length<=1);
  const ids=new Set();
  for(const g of grants) {
    check(g && Object.keys(g).every(k=>['id','kind','label','write'].includes(k)));
    check(typeof g.id==='string' && uuid.test(g.id) && !ids.has(g.id));
    ids.add(g.id);
    check(typeof g.label==='string' && g.label.length>0 && g.label.length<=255 && !/[\p{C}\\/]/u.test(g.label));
    check(g.kind==='folder'?typeof g.write==='boolean':['app','blender'].includes(g.kind) && g.write===undefined);
  }
}

export function parts(name,root=false) {
  if(root && name==='.') return [];
  check(typeof name==='string' && name.length<=1024);
  const items=name.split('/');
  for(const p of items) {
    check(p && p.length<=255 && !/[\p{C}<>:"\\|?*]|[. ]$/u.test(p) &&
      !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?: *\.|$)/i.test(p));
  }
  return items;
}

export function validateDesktop(a,grants) {
  check(a && ['files','app'].includes(a.kind) && ops[a.kind].includes(a.op));
  const g=grants.find(x=>x.id===a.grant);
  check(g && g.kind===(a.kind==='files'?'folder':'app'));
  const keys=['kind','op','grant'];
  if(a.kind==='files') {
    check(g.write || readonly.includes(a.op));
    keys.push('path');
    const p=parts(a.path,a.op==='list');
    if(a.op==='restore') check(/^\.device-trash-[0-9a-f-]{36}$/.test(p.at(-1)));
    if(['move','copy','restore'].includes(a.op)) {
      keys.push('to');
      parts(a.to);
    }
    if(readonly.includes(a.op)) {
      keys.push('offset');
      check(a.offset===undefined || Number.isSafeInteger(a.offset) && a.offset>=0);
    }
    if(a.op==='read' || a.op==='write') {
      keys.push('encoding');
      check(a.encoding===undefined || ['utf8','base64'].includes(a.encoding));
    }
    if(a.op==='write') {
      keys.push('text','revision');
      check(typeof a.text==='string' && a.text.isWellFormed() && Buffer.byteLength(a.text)<=49152);
      check(Buffer.byteLength(a.text,a.encoding || 'utf8')<=32768 && JSON.stringify(a).length<220000);
      check(a.revision===undefined || typeof a.revision==='string' && /^[a-f0-9]{64}$/.test(a.revision));
      if(a.encoding==='base64') check(Buffer.from(a.text,'base64').toString('base64')===a.text);
    }
  } else {
    if(['pressNamed','setNamed'].includes(a.op)){
      keys.push('label');
      check(typeof a.label==='string'&&a.label.trim()&&a.label.length<=120&&!/[\p{C}]/u.test(a.label));
    }
    if(['set','press'].includes(a.op)) {
      keys.push('ref');
      check(typeof a.ref==='string' && /^[a-f0-9]{64}$/.test(a.ref));
    }
    if(a.op==='set'||a.op==='setNamed') {
      keys.push('text');
      check(typeof a.text==='string' && a.text.length<=2000 && !a.text.includes('\0'));
    }
  }
  check(Object.keys(a).every(k=>keys.includes(k)));
  return g;
}
