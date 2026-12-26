// Used for the desktop preview and authoritative host preflight. Dispatch
// recomputes against the latest queues before sending any scenes.
export function planFrames(devices,{source,output,first,last,workers}){
  if(!Number.isInteger(first)||!Number.isInteger(last)||first<1||last>1048574||last<first||last-first>=64)
    throw Error('Invalid frame range');
  if(!Array.isArray(workers)||!workers.length||workers.length>8||new Set(workers).size!==workers.length||workers.includes(source))
    throw Error('Choose 1–8 distinct workers');
  if(typeof output!=='string'||!/^([^#]*\/)?[^/#]*#{1,8}[^/#]*\.png$/i.test(output))
    throw Error('Expected a PNG mask');
  const queues=workers.map(id=>{
    const worker=devices.find(d=>d.id===id);
    const q=worker?.renderQueue;
    if(worker?.batchProtocol!==1||!q||!Number.isInteger(q.pending)||q.pending<0||q.capacity!==8||q.pending>=q.capacity)
      throw Error('Session unavailable or full');
    return {id,load:q.pending};
  });
  const jobs=[];
  for(let frame=first;frame<=last;frame++){
    const next=queues.reduce((a,b)=>a.load<=b.load?a:b);
    if(next.load>=8)throw Error('Insufficient render capacity');
    jobs.push({device:next.id,frame,output:output.replace(/#+/,mask=>String(frame).padStart(mask.length,'0'))});
    next.load++;
  }
  return jobs;
}
