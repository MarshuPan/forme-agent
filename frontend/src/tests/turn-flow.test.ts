import {test} from 'node:test';
import assert from 'node:assert/strict';
import {turnSteps} from '../turn-activity.ts';
import {readConversationTurn} from '../conversation-history.ts';
import {WorkbenchClient} from '../api/client.ts';
import type { BrainEvent } from '../types.ts';

const event=(seq:number,kind:string,x:BrainEvent['payload']):BrainEvent=>({schema_version:1,run_id:'r',
  event_id:String(seq),stream_seq:seq,ts_unix_ms:seq,kind,payload:{[kind]:x}});
test('a terminal follows one intent and does not accept trailing or unrelated output',()=>{
  for(const backend of ['Shell','Pty']) {
    const action={intent_id:'one',backend,scope:'s'};
    const trace=[
      event(1,'ToolCallProposed',{tool:'run',args:{[backend]:{program:'npm',args:['test']}}}),
      event(2,'ActionPlanned',action),event(3,'ActionStarted',action),
      event(4,'ActionOutputDelta',{...action,delta:'\x1b[31mhello\x1b[0m'}),
      event(5,'ActionOutputDelta',{...action,delta:'wrong',intent_id:'two'}),
      event(6,'ActionOutputDelta',{...action,delta:'wrong',backend:'Mcp'}),
      event(7,'ActionOutputDelta',{...action,delta:' world',truncated:true}),
      event(8,'ActionCompleted',action),event(9,'ActionOutputDelta',{...action,delta:'late'}),
    ];
    const [step]=turnSteps(trace);
    assert.equal(step.command,'npm test');
    assert.equal(step.output,'hello world');
    assert.equal(step.phase,'done');
    assert.ok(step.clipped);
    assert.equal(turnSteps(trace.slice(0,3))[0].phase,'running');
  }
});
test('a live snapshot never advances the cursor, reads the answer early or survives cancellation',async()=>{
  const accepted=event(1,'RunAccepted',{source:'UserTurn',session_ref:'s',input_ref:'first'});
  let cancelled=false,foreign=false;
  const api=new WorkbenchClient(async path=>{
    const url=String(path);
    if(url.includes('/answer')) throw Error('unexpected final read');
    if(url.includes('/events?')) {
      assert.match(url,/live=1/);
      const e=cancelled?event(2,'RunAborted',{}):accepted;
      return new Response('data: '+JSON.stringify(e)+'\n\nevent: forme-preview\ndata: '+
        JSON.stringify({schema_version:1,run:foreign?'other':'r',text:'partial'})+'\n\n');
    }
    return Response.json({schema_version:1,run:'r',source:'UserTurn',session:'s',last_stream_seq:cancelled?2:1,status:cancelled?'Aborted':'Running'});
  });
  const first=await readConversationTurn(api,'s','r');
  assert.equal(first.preview,'partial');
  assert.equal(first.answer,null);
  assert.equal(first.events.watermark,1);
  const repeated=await readConversationTurn(api,'s','r',first);
  assert.equal(repeated.events.events.length,1);
  foreign=true;await assert.rejects(readConversationTurn(api,'s','r',first));
  foreign=false;cancelled=true;
  const last=await readConversationTurn(api,'s','r',first);
  assert.equal(last.preview,null);
  assert.equal(last.summary.status,'Aborted');
});
