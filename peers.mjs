import fs from 'node:fs/promises';
import path from 'node:path';

export async function request(entry, route, body, timeout, signal) {
  const response = await fetch('http://127.0.0.1:'+entry.port+route,{
    method:'POST', redirect:'error', signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(timeout)]),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+entry.control},
    body:JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || 'Relay unavailable');
  return data;
}

export async function discover(dir,signal) {
  const names = await fs.readdir(dir).catch(error => { if(error.code==='ENOENT') return []; throw error; });
  const results = await Promise.all(names.filter(n=>/^[0-9a-f-]{36}\.json$/.test(n)).map(async name => {
    try {
      const entry = JSON.parse(await fs.readFile(path.join(dir,name),'utf8'));
      if (!Number.isInteger(entry.port) || entry.port<27961 || entry.port>27976 || !/^[a-f0-9]{64}$/.test(entry.control)) return;
      const {device} = await request(entry,'/status',{},3200,signal);
      if (device) return {device,entry};
    } catch { /* A relay may have ended while the directory was being read. */ }
  }));
  return results.filter(Boolean).sort((a,b)=>a.entry.port-b.entry.port);
}
