import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConversationCommands } from '../conversation.ts';
import { WorkbenchClient } from '../api/client.ts';
import { turnSteps } from '../turn-activity.ts';
import { terminalText } from '../terminal-text.ts';
import { adjustmentStatus, parseQueue, queueStatus, type Adjustment } from '../turn-input.ts';
import type { BrainEvent, RunSummary } from '../types.ts';

function event(seq:number, kind:string, value: BrainEvent['payload']): BrainEvent {
  return { schema_version:1, run_id:'r', event_id:'e'+seq, kind, stream_seq:seq, payload:{[kind]:value} };
}

test('interleaved batch keeps each file with its output and final receipt', () => {
  const proposal = (id:number) => event(id, 'ToolCallProposed', {tool:'files', args:{File:{operation:'Read',path:'src/file-'+id}}});
  const first = {intent_id:'one',backend:'File'}, second = {...first,intent_id:'two'};
  const result = turnSteps([
    proposal(1),proposal(2),event(3,'ActionPlanned',first),event(4,'ActionPlanned',second),
    event(5,'ActionStarted',second),event(6,'ActionStarted',first),
    event(7,'ActionOutputDelta',{...second,delta:'2'}),event(8,'ActionCompleted',second),
    event(9,'ActionOutputDelta',{...first,delta:'1'}),event(10,'ActionFailed',first),
  ]);
  assert.deepEqual(result.map(x=>[x.title,x.output,x.phase]),[['读取 file-1','1','failed'],['读取 file-2','2','done']]);
});

test('terminal display only allows SGR and plain progress text', () => {
  const raw = '\x1b]52;c;private\x07ok\x1b[2J\x1b[32m!\x1b[0m\r25%\b\x9dtitle\x9c\x1b]8;;https://invalid\x1b\\\x1b[31';
  assert.equal(terminalText(raw,true),'ok\x1b[32m!\x1b[0m\r25%\b');
  assert.equal(terminalText(raw),'ok!\r25%');
  assert.equal(terminalText('ok\x1b]0;partial',true),'ok');
  assert.equal(terminalText('ok\x1bPcommands\x1b\\\u202e',true),'ok');
});

test('only the original completed turn may release its queue', () => {
  const queue = {session:'s',run:'r',workspace:'w',profile:'p',text:'next'};
  const summary:RunSummary = {schema_version:1, session:'s',run:'r',workspace:'w',status:'Complete',
    source:'UserTurn', last_stream_seq:5,result:null};
  assert.equal(queueStatus(queue,summary,'s','w','p'),'ready');
  for (const status of ['Waiting','Running','Accepted'] as const) {
    assert.equal(queueStatus(queue,{...summary,status},'s','w','p'),'waiting');
  }
  for (const status of ['Aborted','Failed','Limited'] as const) {
    assert.equal(queueStatus(queue,{...summary,status},'s','w','p'),'hold');
  }
  for (const field of ['session','workspace','profile','run']) {
    assert.equal(queueStatus({...queue,[field]:'other'},summary,'s','w','p'),'hold');
  }
  assert.equal(queueStatus(queue,null,'s','w','p'),'hold');
});

test('turn input receipts require matching command, run, scope, adapter and cursor', () => {
  const request:Adjustment = {schema_version:1,session:'s',run:'r',after:4,command:'id',text:'input'};
  const receipt = {channel_adapter:'forme:turn-input',participant:'id',scope:'s',carrier:'applied'};
  const kind = 'CommunicationEventReceived';
  assert.equal(adjustmentStatus(request,[event(5,kind,{...receipt,carrier:'accepted'})]),'accepted');
  assert.equal(adjustmentStatus(request,[event(5,kind,receipt)]),'applied');
  assert.equal(adjustmentStatus(request,[event(4,kind,receipt),{...event(5,kind,receipt),run_id:'other'}]),null);
  for (const field of Object.keys(receipt)) {
    assert.equal(adjustmentStatus(request,[event(5,kind,{...receipt,[field]:'other'})]),null);
  }
});

test('restoring a queued draft rejects stale sessions and malformed receipts', () => {
  const draft = {schema_version:1,key:'queued:one',session:'s',run:'r',revision:20,workspace:'w',profile:'agent',text:'next'};
  const value = {schema_version:1,draft,bound:false};
  assert.deepEqual(parseQueue(value,'s'),{draft,bound:false});
  assert.throws(()=>parseQueue(value,'other'));
  assert.throws(()=>parseQueue({...value,draft:{...draft,key:'other'}},'s'));
  assert.throws(()=>parseQueue({...value,draft:null,bound:true},'s'));
});

test('submission retry after lost response keeps original queue command, input and profile', async () => {
  const calls:unknown[] = [];
  const client = new WorkbenchClient();
  client.submit = async command => {
    calls.push(command);
    if(calls.length===1) throw new Error('lost response');
    return 'r2';
  };
  const actions = new ConversationCommands();
  await assert.rejects(actions.submit(client,'s','next','agent','w',undefined,undefined,'queued:original')!);
  assert.equal(actions.pending,'turn');
  await actions.submit(client,'s','new text','different','w');
  assert.deepEqual(calls[0],calls[1]);
  assert.equal((calls[0] as {idempotency_key:string}).idempotency_key,'queued:original');
  assert.equal(actions.pending,null);
});
