import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkbenchClient } from '../api/client.ts';
import { ConversationCommands } from '../conversation.ts';
import { addDraftFiles, quotedDraft } from '../draft-files.ts';
import { excerpt, matchingSessions, searchPage } from '../conversation-search.ts';
import type { RunSummary, WorkbenchSessionRecord } from '../types.ts';

const session:WorkbenchSessionRecord={schema_version:1,session:'s',title:'Studio 笔记',workspace:'研发',archived:false,created_at:1,updated_at:2};
const run:RunSummary={schema_version:1,run:'r',session:'s',source:'UserTurn',status:'Complete',workspace:'研发',result:null,last_stream_seq:1};
const file=(name:string)=>new File(['file'],name,{type:'text/plain',lastModified:1});

test('search scopes by archive state, title and workspace',()=>{
  const list=[session,{...session,session:'other',archived:true}];
  assert.equal(matchingSessions(list,false,' STUDIO ')[0].session,'s');
  assert.equal(matchingSessions(list,true,'研发')[0].session,'other');
  assert.equal(matchingSessions(list,false,'无').length,0);
  assert.equal(excerpt('工作  记录','工作 记录'),'工作 记录');
});

test('body search excludes unrelated runs and verifies the answer belongs to the input',async()=>{
  const api=new WorkbenchClient();
  api.run=async()=>run;
  api.events=async()=>'data: '+JSON.stringify({schema_version:1,run_id:'r',stream_seq:1,event_id:'e',ts_unix_ms:1,kind:'RunAccepted',
    payload:{RunAccepted:{source:'UserTurn',session_ref:'s',input_ref:'今日计划'}}})+'\n\n';
  api.answer=async()=>({schema_version:1,run:'r',answer:'测试完成'});
  const control=new AbortController();
  const found=await searchPage(api,[run,{...run,session:'wrong'}],'测试',control.signal);
  assert.equal(found.hits[0].source,'回答');
  assert.equal(found.failed,1);
  assert.equal((await searchPage(api,[run],'今日',control.signal)).hits[0].source,'提问');
  api.answer=async()=>({schema_version:1,run:'wrong',answer:'测试完成'});
  assert.equal((await searchPage(api,[run],'测试',control.signal)).hits.length,0);
  control.abort();await assert.rejects(searchPage(api,[run],'测试',control.signal));
});

test('quotes preserve the draft and enforce its limit',()=>{
  assert.equal(quotedDraft('一\n二','追问',20),'> 一\n> 二\n\n追问');
  assert.equal(quotedDraft('一','追问',4),null);
});

test('staged files reject duplicate selections, empty or oversized files before upload',()=>{
  const {files,error}=addDraftFiles([file('one')],[file('one'),new File([],'empty'),file('two'),new File([new Uint8Array(4194305)],'big')]);
  assert.deepEqual(files.map(f=>f.name),['one','two']);
  assert.match(error,/empty/); assert.match(error,/big/);
  assert.equal(addDraftFiles([],Array.from({length:10},(_,i)=>file(i+'.txt'))).files.length,8);
});

test('lost second file receipt freezes selection, retries only that file with the same key, then sends once',async()=>{
  const api=new WorkbenchClient();
  const commands=new ConversationCommands();
  const requests:Array<[string,string,string|undefined]>=[];
  let created=0, sent=0;
  api.createWorkbenchSession=async()=>{created++;return session;};
  api.uploadArtifact=async(id,_,f,key)=>{
    requests.push([id,f.name,key]);
    if(requests.length===2) throw Error('lost');
    return {schema_version:1,content_ref:'test',content_digest:'hash',scope:'s',bytes:4,file_name:f.name,media_type:f.type};
  };
  api.submit=async command=>{sent++;assert.equal(command.session,'s');assert.equal(command.input,'original');return 'r';};
  const first=commands.submit(api,null,'original','agent','研发',undefined,undefined,undefined,undefined,[file('one'),file('two')]);
  assert.equal(commands.submit(api,null,'duplicate','agent'),null);
  await assert.rejects(first!);
  assert.equal(commands.sendingFile?.filename,'two');
  assert.equal(sent,0);
  await commands.submit(api,null,'different','agent',null,undefined,undefined,undefined,undefined,[file('three')]);
  assert.equal(created,1);assert.equal(sent,1);
  assert.deepEqual(requests[1],requests[2]);
  assert.notEqual(requests[0][2],requests[1][2]);
  assert.deepEqual(requests.map(r=>r[1]),['one','two','two']);
  assert.equal(commands.pending,null);
});
