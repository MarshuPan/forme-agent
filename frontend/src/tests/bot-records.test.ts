import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionLedger, botActivity, readActivity, remoteAttempt, scopedItems } from '../bot-records.ts';
import { WorkbenchClient } from '../api/client.ts';
import { assignmentViews } from '../assignments.ts';
import { parseExcerpt, prepareExcerpt } from '../report-excerpt.ts';
import type { BrainEvent, RunSummary } from '../types.ts';
import type { WorkbenchSnapshot } from '../workbench.ts';

const v = { schema_version: 1 as const };
const role = { ...v, name: '审校', duty: '检查出处', since_revision: 2 };
const goal = { ...v, id: 'news', revision: 3, workspace: 'w', name: '专栏', goal: '写作', workflow: '', bots: [role], projects: [] };
const target = { ...v, id: 'news', revision: 2, bot: role.name, project: null };
const run: RunSummary = { ...v, source: 'UserTurn', session: 's', workspace: 'w', run: 'r', status: 'Complete', last_stream_seq: 2, result: null };
const assignment = { ...v, session: 's', workspace: 'w', target, submitted: true, run: 'r' };
const rows = assignmentViews([assignment], [{ ...v, session:'s', workspace:'w', title:'复核', archived:false, created_at:1, updated_at:1 }], [run]);
const entries = botActivity(goal,role,rows,[run],[]);
function event(kind: string, seq: number, data: Record<string, string | string[] | null>): BrainEvent {
  return { ...v, run_id: 'r', stream_seq: seq, event_id: 'e'+seq, kind, payload: { [kind]: data } };
}

test('report excerpts require literal text, a finished report and the original acknowledgement',async () => {
  const command = await prepareExcerpt(run,'甲乙丙','甲乙');
  assert.deepEqual(command,await prepareExcerpt(run,'甲乙丙','甲乙'));
  assert.notEqual(command.command,(await prepareExcerpt(run,'甲乙丙','丙')).command);
  await assert.rejects(prepareExcerpt(run,'甲乙丙','甲丙'));
  await assert.rejects(prepareExcerpt({...run,status:'Waiting'},'甲乙丙','甲'));
  const key = 'sha256:' + '3'.repeat(64);
  const result = {...v,status:'Confirmed',command:command.command,binding:key,candidate:'report-candidate:'+key,event:'report-excerpt:'+key+':receipt'};
  assert.equal(parseExcerpt(result,command),result.candidate);
  assert.throws(()=>parseExcerpt({...result,command:'other'},command));
  assert.throws(()=>parseExcerpt({...result,event:'other'},command));
});

test('all user turns remain visible while unrelated sessions, jobs and recreated roles stay isolated', () => {
  const turns = [run, { ...run, run: 'past' }, { ...run, session: 'other', run: 'foreign' }, { ...run, run: 'job', source: 'Schedule' }];
  assert.deepEqual(botActivity(goal,role,rows,turns,[]).map(e=>e.run.run), ['r','past']);
  const newRole = { ...role, since_revision: 3 };
  assert.deepEqual(botActivity({ ...goal, bots: [newRole] },newRole,rows,turns,[]), []);
  assert.throws(()=>botActivity(goal,role,rows,[run,run],[]));
  assert.throws(()=>botActivity(goal,role,rows,[{ ...run, workspace: 'other' }],[]));
});

test('candidate review needs the originating run, workspace, valid decision and matching snapshot', () => {
  const item = { ...v, kind: 'Candidate' as const, id: 'one', run:'r', scope:'w', event:'e1', stream_seq:1, at:1,
    summary:'待核实', state:'Candidate', content:null, tier:null, confidence:null, evidence:[], evidence_count:0,
    derived:[], derived_count:0, reviews:['Promote' as const], learning:null };
  const page: WorkbenchSnapshot = { ...v, section:'Cognition', total: 3, offset:0, digest:'d', next_offset:null,
    items:[item, { ...item, run:'other' }, { ...item, scope:'w2' }] };
  const view = () => scopedItems(page,entries,'w','Cognition',0,'d');
  assert.deepEqual(view(),[item]);
  item.state = 'Downgraded';
  assert.deepEqual(view(),[item]);
  item.state = 'Rejected';
  assert.throws(view);
  item.state = 'Candidate';
  page.digest='changed';
  assert.throws(view);
});

test('approval links require matching action digest, scope and granted outcome; unknown remote effects remain visible', () => {
  const request = { approval_id:'a', plan_digest:'p', scope:'w', requested_permissions:['read'] };
  const plan = { intent_id:'i', approval_ref:'a', backend:'Remote', plan_digest:'p', scope:'w', remote_placement:'placement' };
  const ledger = (digest: string, outcome: string) => actionLedger([
    event('ApprovalRequested',1,request),event('ApprovalResolved',2,{ approval_id:'a', outcome }),
    event('ActionPlanned',3,{ ...plan,plan_digest:digest }),event('ActionOutcomeUnknown',4,{ intent_id:'i',remote_lease:'lease-9' }),
  ]);
  const valid = ledger('p','Granted');
  assert.match(valid[2].detail,/read/);
  assert.equal(valid[2].attention,false);
  assert.match(valid[3].detail,/lease-9/);
  assert.equal(valid[3].attention,true);
  assert.equal(ledger('changed','Granted')[2].attention,true);
  assert.equal(ledger('p','Denied')[2].attention,true);
});

test('a federated plan before approval links only to an unambiguous request in the same scope', () => {
  const plan = { intent_id:'i', backend:'Remote', plan_digest:'p', scope:'w', remote_placement:'peer-plan', approval_ref:null };
  const request = { approval_id:'a', plan_digest:'p', scope:'w', requested_permissions:['file:write'] };
  const check = (scope:string, duplicate=false) => actionLedger([event('ActionPlanned',1,plan),
    ...(duplicate ? [event('ActionPlanned',2,{...plan,intent_id:'other'})] : []),
    event('ApprovalRequested',3,{...request,scope}),event('ApprovalResolved',4,{ approval_id:'a',outcome:'Granted' })]);
  assert.match(check('w').at(-1)!.detail,/file:write/);
  assert.equal(check('w').at(-1)!.label,'审批与远端动作匹配');
  for (const facts of [check('other'),check('w',true)]) {
    assert.equal(facts[0].attention,true);
    assert.doesNotMatch(facts.at(-1)!.detail,/file:write/);
  }
});

test('only one unresolved remote action with a matching plan and started lease can be checked', () => {
  const remote = { intent_id:'i', backend:'Remote', scope:'w' };
  const plan = event('ActionPlanned',1,{...remote,remote_placement:'rp'});
  const start = event('ActionStarted',2,{...remote,remote_lease:'lease'});
  const unknown = event('ActionOutcomeUnknown',3,{intent_id:'i',remote_lease:'lease'});
  const stream = [plan,start,unknown];
  assert.deepEqual(remoteAttempt(stream),{intent:'i',lease:'lease'});
  const withReceipt = (intent_id:string,remote_receipt:string|null) => actionLedger([...stream,
    event('ActionCompleted',4,{intent_id,remote_receipt})])[2];
  assert.equal(withReceipt('i','original').label,'曾等待回执');
  assert.equal(withReceipt('i','original').attention,false);
  assert.equal(withReceipt('other','unrelated').attention,true);
  assert.equal(withReceipt('i',null).attention,true);
  for (const invalid of [[start,unknown],[plan,unknown],[...stream,unknown],[plan,start,
      event('ActionOutcomeUnknown',3,{intent_id:'i',remote_lease:'other'})],
    [...stream,event('ActionCompleted',4,{intent_id:'i'})],[...stream,event('RunFailed',4,{})]]) {
    assert.equal(remoteAttempt(invalid),null);
  }
});

test('a remote check must echo the same operation and cannot move backwards',async () => {
  let change: Record<string,string> = {}, seq = 9;
  const api = new WorkbenchClient(async (url, request) => {
    assert.match(String(url),/brain\/workbench\/remote-check$/);
    const check = JSON.parse(String(request?.body));
    assert.deepEqual(Object.keys(check).sort(),['command','intent','lease','run','schema_version','session','workspace']);
    return Response.json({...v,check:{...check,...change},last_stream_seq:seq});
  });
  const probe = () => api.checkRemote({...run,status:'Waiting'},{intent:'i',lease:'lease'});
  assert.equal(await probe(),9);
  for (const key of ['intent','lease','command','session','workspace','run']) {
    change = {[key]:'wrong'};
    await assert.rejects(probe());
  }
  change = {}; seq = 1;
  await assert.rejects(probe());
});

test('a missing stream event or foreign answer cannot certify a prior delivery', async () => {
  const stream = [event('RunAccepted',1,{ source:'UserTurn',session_ref:'s' }), event('SessionBound',2,{ workspace:'w' })];
  let reply = 'r';
  const api = { run: async () => run, answer: async () => ({ ...v, run: reply, answer:'结果' }),
    events: async () => stream.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('') };
  assert.equal((await readActivity(api,entries[0])).answer,'结果');
  reply = 'wrong';
  await assert.rejects(readActivity(api,entries[0]));
  stream.pop(); reply='r';
  await assert.rejects(readActivity(api,entries[0]));
});
