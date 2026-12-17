// Cross-language contract check. The Rust test owns all remote effects and evidence.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { WorkbenchClient } from '../frontend/src/api/client.ts';
import { readActivity } from '../frontend/src/bot-records.ts';

const cwd = resolve(import.meta.dirname, '..');
execFileSync(process.platform === 'win32' ? 'py' : 'python3',
  [...(process.platform === 'win32' ? ['-3'] : []), 'tools/build_resources.py', 'check'], {cwd,stdio:'inherit'});
const output = execFileSync('cargo',['test','-p','forme-harness','--test','m4_federation_contract',
  'remote_bot_rechecks_scope_and_peer','-j','3','--','--nocapture'], {
  cwd, env:{...process.env,FORME_VERIFY_REMOTE_EVENTS:'1'}, encoding:'utf8', maxBuffer:2*1024*1024
});
const lines = output.split(/\r?\n/).filter(line=>line.startsWith('FORME_REMOTE_EVENTS='));
assert.equal(lines.length,1);
const {before,after,observation,dispatches} = JSON.parse(lines[0].slice('FORME_REMOTE_EVENTS='.length));
assert.equal(dispatches,1);
const { run, session, workspace } = before.run;
const entry = {run:before.run,row:{item:{session,workspace}}};
const read = snapshot => readActivity({
  run:async id=>{assert.equal(id,run); return snapshot.run;},
  events:async id=>{
    assert.equal(id,run);
    return snapshot.events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('');
  },
  answer:async id=>{assert.equal(id,run);return {schema_version:1,run,answer:null};}
},entry);
const waiting = await read(before);
assert.equal(waiting.status,'Waiting');
assert.ok(waiting.attempt);
assert.ok(waiting.facts.some(f=>f.label==='审批与远端动作匹配'));
const api = new WorkbenchClient(async (path, request) => {
  assert.equal(path,'/api/v1/brain/workbench/remote-check');
  const sent = JSON.parse(request.body);
  // A new client command ID is the only field that varies.
  const check = {...observation.check,command:sent.command};
  assert.deepEqual(sent,check);
  return Response.json({...observation,check});
});
const seq = await api.checkRemote(before.run,waiting.attempt);
const finished = await read(after);
assert.equal(finished.status,'Complete');
assert.equal(finished.watermark,seq);
assert.equal(finished.attempt,null);
assert.ok(finished.facts.some(f=>f.label==='曾等待回执' && !f.attention));
assert.deepEqual(after.events.slice(0,before.events.length),before.events);
for (const kind of ['ActionStarted','ActionOutcomeUnknown','ActionCompleted','VerificationFinished','RunComplete']) {
  assert.equal(after.events.filter(e=>e.kind===kind).length,1);
}
const receipt = after.events.find(e=>e.kind==='ActionCompleted').payload.ActionCompleted.remote_receipt;
assert.ok(receipt && finished.facts.some(f=>f.label==='动作完成'&&f.detail.includes(receipt)));
assert.ok(finished.facts.some(f=>f.label==='验收记录' && f.detail.endsWith('Pass')));
console.log('PASS remote event contract',JSON.stringify({dispatches,waiting:waiting.watermark,complete:seq}));
