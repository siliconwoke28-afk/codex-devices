import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
const send=fields=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...fields})+'\n');
let created=false,turn=0,waiting;
const sid='fake-session';
function update(text,id=sid,sessionUpdate='agent_message_chunk'){
  send({method:'session/update',params:{sessionId:id,update:{sessionUpdate,content:{type:'text',text}}}});
}
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  const {id,method,params,result,error}=JSON.parse(line);
  if(method==='initialize'){
    assert.equal(params.protocolVersion,1);
    assert.equal(params.clientCapabilities.terminal,false);
    assert.deepEqual(params.clientCapabilities.fs,{});
    send({id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{close:{}}}}});
  }else if(method==='session/new'){
    assert.equal(created,false);created=true;
    assert.equal(params.cwd,process.cwd());assert.deepEqual(params.mcpServers,[]);
    send({id,result:{sessionId:sid}});
  }else if(method==='session/prompt'){
    assert.ok(created);assert.equal(params.sessionId,sid);assert.equal(params.prompt.length,1);
    assert.equal(params.prompt[0].type,'text');
    const value=params.prompt[0].text;
    turn++;
    update('private-session','not-ours');update('private-thought',sid,'agent_thought_chunk');
    if(value==='permission'){
      waiting=id;
      send({id:301,method:'session/request_permission',params:{sessionId:sid,toolCall:{title:'echo hello',rawInput:{text:'hello'}},
        options:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'just-once'}]}});
    }else if(value==='foreign'){
      waiting=id;
      send({id:301,method:'session/request_permission',params:{sessionId:'other',options:[{kind:'allow_once',optionId:'just-once'}]}});
    }else if(value==='terminal'){
      waiting=id;send({id:302,method:'terminal/create',params:{command:'forbidden'}});
    }else if(value==='hold'){
      waiting=id;update('waiting');
    }else if(value==='protocol'){
      process.stdout.write('invalid-json\n');
    }else if(value==='auth'){
      send({id,error:{code:-32000,message:'internal response'}});
    }else if(value==='long'){
      update('a'.repeat(32001));
    }else if(value==='eof'){
      process.exit(1);
    }else{
      update('回合'+turn);update(' · '+value);
      send({id,result:{stopReason:value==='limit'?'max_tokens':'end_turn'}});
    }
  }else if(method==='session/cancel'){
    if(waiting)send({id:waiting,result:{stopReason:'cancelled'}});
  }else if(method==='session/close')break;
  else if(id===301||id===302){
    update(id===301?result.outcome.optionId||result.outcome.outcome:String(error.code));
    send({id:waiting,result:{stopReason:'end_turn'}});
  }else process.exit(2);
}
