import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { WorkbenchClient } from '../api/client.ts';
import type { ConversationTurn } from '../conversation-history.ts';
import { emptyEvents } from '../events.ts';
import { followTurn } from '../live-turn.ts';
import { turnSteps } from '../turn-activity.ts';

function fixture() {
  const abort = new AbortController();
  let wire!: ReadableStreamDefaultController<Uint8Array>;
  let request = '';
  const api = new WorkbenchClient(async path => {
    request = String(path);
    const stream = new ReadableStream<Uint8Array>({start(c){wire=c;}});
    return new Response(stream, {headers:{'content-type':'text/event-stream','x-forme-stream':'1'}});
  });
  const start = {summary:{run:'r', source:'UserTurn',status:'Running',session:'s'},
    events:emptyEvents('r'),input:'hello',answer:null,acceptedAt:1} as ConversationTurn;
  const updates: ConversationTurn[]=[];
  return { api, updates, abort, start, path:()=>request,
    run:(turn=start)=>followTurn(api, turn, abort.signal, value=>updates.push(value)),
    push:(s:string)=>wire.enqueue(new TextEncoder().encode(s)),
    split:(s:string)=>{for(const b of new TextEncoder().encode(s)) wire.enqueue(Uint8Array.of(b));},
    end:()=>wire.close() };
}
const preview = (text:string,run='r')=>'event: forme-preview\r\ndata: '+JSON.stringify({schema_version:1,run,text})+'\r\n\r\n';
const delta = (delta:string)=>'event: forme-text\ndata: '+JSON.stringify({schema_version:1,run:'r',delta})+'\n\n';
function event(seq:number,kind:string) {
  const body={schema_version:1,event_id:'e'+seq,kind,run_id:'r',stream_seq:seq,
    payload:{[kind]:{backend:'Shell',intent_id:'tool1',delta:'output'}}};
  return 'id: r|'+seq+'\nevent: forme-event\ndata: '+JSON.stringify(body)+'\n\n';
}

test('three public updates are visible before EOF, including byte-split UTF-8 and CRLF', async()=>{
  const f=fixture();
  const task=f.run();
  f.push(': heartbeat\n\n');
  f.split(preview('你'));
  await setImmediate();
  assert.equal(f.updates.at(-1)?.preview,'你');
  f.split(delta('好'));
  await setImmediate();
  assert.equal(f.updates.at(-1)?.preview,'你好');
  f.push(delta('！'));
  await setImmediate();
  assert.deepEqual(f.updates.map(x=>x.preview),['你','你好','你好！']);
  assert.ok(f.updates.every(x=>x.answer===null && x.events.watermark===0));
  f.end();
  assert.ok(await task);
});

test('tool output arrives in place and a partial last frame does not advance the resume cursor',async()=>{
  const f=fixture();
  const task=f.run();
  f.push(preview('temporary')+event(1,'ActionStarted')+event(2,'ActionOutputDelta')+event(2,'ActionOutputDelta')+event(3,'ActionCompleted').slice(0,-2));
  f.end();
  await task;
  const turn=f.updates.at(-1)!;
  assert.equal(turn.preview,null);
  assert.equal(turn.events.watermark,2);
  assert.equal(turnSteps(turn.events.events)[0].output,'output');
  const resumed=f.run(turn);
  assert.match(f.path(),/after=2&live=1&follow=1$/);
  f.push(event(3,'ActionCompleted')+event(4,'RunComplete')+preview('late'));
  await resumed;
  assert.equal(f.updates.at(-1)?.events.watermark,4);
  assert.equal(f.updates.at(-1)?.preview,null);
});
test('wrong run, missing baseline, sequence gaps and retired login prevent publication',async()=>{
  for (const frame of [preview('bad','other'),delta('missing'),event(2,'ActionStarted'),'logout']) {
    const f=fixture();
    const task=f.run();
    if (frame==='logout') f.api.clear();
    f.push(frame==='logout'?preview('private'):frame);
    f.end();
    await assert.rejects(task);
    assert.equal(f.updates.length,0);
  }
});
