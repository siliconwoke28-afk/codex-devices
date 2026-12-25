const start='http://127.0.0.1:27862/start';
function panel(query){
  return chrome.windows.create({
    url:chrome.runtime.getURL('panel.html')+'?'+query,
    type:'popup', width:468, height:720, focused:true
  });
}
chrome.action.onClicked.addListener(tab=>{
  if(!tab.incognito)void panel(tab.url===start?'multi=1':'tab='+tab.id);
});
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(message!=='wake'||sender.id!==chrome.runtime.id||sender.frameId!==0||
     sender.url!==start||!sender.tab||sender.tab.incognito)return;
  void panel('multi=1&wake='+sender.tab.id).then(()=>respond(true),()=>respond(false));
  return true;
});
