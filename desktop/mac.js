// JXA runs in the local user's graphical session. Never evaluate request text.
ObjC.import('AppKit');
function run() {
  const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const a=JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding)));
  const ws=$.NSWorkspace.sharedWorkspace;
  if(a.op==='launch') {
    if(!ws.openURL($.NSURL.fileURLWithPath(a.path))) throw Error('APP_UNAVAILABLE');
    return JSON.stringify({launched:true});
  }
  const apps=ws.runningApplications;
  const targets=[];
  for(let i=0;i<apps.count;i++) {
    const app=apps.objectAtIndex(i);
    if(!app.bundleURL.isNil() && ObjC.unwrap(app.bundleURL.path.stringByResolvingSymlinksInPath)===a.path)
      targets.push(app);
  }
  if(targets.length!==1) throw Error('APP_UNAVAILABLE');
  const app=targets[0];
  const pid=Number(app.processIdentifier);
  const target=String(pid)+'-'+String(app.launchDate.timeIntervalSince1970);
  if(a.target && a.target!==target) throw Error('STALE_CONTROL');
  if(a.op==='focus') {
    if(!app.activateWithOptions(2)) throw Error('APP_UNAVAILABLE');
    return JSON.stringify({focused:true});
  }
  if(a.op==='close') {
    if(!app.terminate) throw Error('APP_UNAVAILABLE');
    return JSON.stringify({closeRequested:true});
  }
  const processes=Application('System Events').applicationProcesses.whose({unixId:pid})();
  if(processes.length!==1) throw Error('APP_UNAVAILABLE');
  const proc=processes[0];
  const window=proc.windows[0];
  if(!window.exists()) throw Error('APP_UNAVAILABLE');
  const title=String(window.name() || '');
  const queue=[{node:window,path:'0'}];
  const items=[];
  for(let i=0;i<queue.length && i<80;i++) {
    const entry=queue[i], el=entry.node;
    let role,sub;
    try {role=String(el.role() || '');sub=String(el.subrole() || '');}
    catch(e) {continue;}
    if(/secure|password/i.test(sub+' '+role)) continue;
    const children=el.uiElements;
    const count=Math.min(children.length,80-queue.length);
    for(let j=0;j<count;j++) queue.push({node:children[j],path:entry.path+'.'+j});
    let label='';
    try {label=String(el.name() || el.description() || '').slice(0,120);} catch(e) {}
    if(!['AXWindow','AXButton','AXCheckBox','AXRadioButton','AXMenuButton','AXPopUpButton','AXLink','AXTextField','AXTextArea','AXComboBox','AXStaticText'].includes(role)) continue;
    const key=JSON.stringify([title,entry.path,role,sub,label]);
    const press=['AXButton','AXCheckBox','AXRadioButton','AXMenuButton','AXPopUpButton','AXLink'].indexOf(role)!==-1 && el.enabled();
    let set=false;
    try {set=['AXTextField','AXTextArea','AXComboBox'].indexOf(role)!==-1 && el.enabled() && el.attributes.byName('AXValue').settable();} catch(e) {}
    if(a.op==='inspect') {
      const item={key:key,role:role,label:label,press:press,set:set};
      if(set || role==='AXStaticText') {
        try {item.value=String(el.value() || '').slice(0,160);} catch(e) {}
      }
      items.push(item);
    } else if(a.control===key && a.target===target && !app.isTerminated && proc.unixId()===pid) {
      if(a.op==='press' && press) el.actions.byName('AXPress').perform();
      else if(a.op==='set' && set) el.value=a.text;
      else throw Error('STALE_CONTROL');
      return JSON.stringify({performed:true});
    }
  }
  if(a.op!=='inspect') throw Error('STALE_CONTROL');
  return JSON.stringify({target:target,items:items});
}
