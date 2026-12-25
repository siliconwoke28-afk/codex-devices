const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('devices',{
  supportsEgo:process.platform==='darwin',
  request:(op,data)=>ipcRenderer.invoke('devices',op,data),
  listen:fn=>ipcRenderer.on('state',(_event,value)=>fn(value))
});
