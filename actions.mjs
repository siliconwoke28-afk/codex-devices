const commands = new Set(['snapshot', 'click', 'fill']);
const fail = message => { throw new Error(message); };
export const browserOps=['tabs','open','focus','navigate','reload','snapshot','scroll','click','fill'];
export function webUrl(value) {
  if(typeof value!=='string'||value.length>2048||!/^https?:\/\//i.test(value))fail('Expected an HTTP or HTTPS URL');
  const url=new URL(value);
  if(url.username||url.password)fail('Credentials in URLs are not supported');
  return url;
}
function checkScope(device,url) {
  if(device.scope==='sites'&&!device.sites.includes(url.origin))fail('Site outside shared scope');
}

export function validateAction(action,device={}) {
  if(action?.kind==='browser') {
    if(!['all','sites'].includes(device.scope))fail('Choose multi-tab sharing on the device');
    const {op,tab,url,dy,ref,text}=action;
    if(!browserOps.includes(op))fail('Unknown browser operation');
    const keys=['kind','op'];
    if(!['tabs','open'].includes(op)){
      if(!Number.isSafeInteger(tab)||tab<=0)fail('Expected a tab ID');
      keys.push('tab');
    }
    if(['open','navigate'].includes(op)){
      checkScope(device,webUrl(url));
      keys.push('url');
    }
    if(op==='scroll'){
      if(!Number.isInteger(dy)||!dy||Math.abs(dy)>5000)fail('Expected a nonzero scroll distance up to 5000 pixels');
      keys.push('dy');
    }
    if(['click','fill'].includes(op)){
      validateAction({kind:op,ref,...(op==='fill'?{text}:{})});
      keys.push('ref');
      if(op==='fill')keys.push('text');
    }
    if(Object.keys(action).some(k=>!keys.includes(k)))fail('Unexpected argument');
    return;
  }
  if(device.scope)fail('Use device_browser with an explicit tab ID');
  if (!action || !commands.has(action.kind)) fail('Unknown browser action');
  const keys = ['kind'];
  if (action.kind !== 'snapshot') {
    keys.push('ref');
    if (typeof action.ref !== 'string' || !/^[a-f0-9-]{36}:[0-9]{1,3}$/.test(action.ref)) fail('Invalid element reference');
  }
  if (action.kind === 'fill') {
    keys.push('text');
    if (typeof action.text !== 'string' || action.text.length > 1000) fail('Expected up to 1000 characters');
  }
  if (Object.keys(action).some(k => !keys.includes(k))) fail('Unexpected argument');
}
