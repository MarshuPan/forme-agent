import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkbenchClient } from '../api/client.ts';
import { ConversationCommands } from '../conversation.ts';
import { assignmentViews, conversationTitle, parseAssignments, type Assignment } from '../assignments.ts';
import type { RunSummary, WorkbenchSessionRecord } from '../types.ts';

const v = { schema_version: 1 as const };
const target = { ...v, id: 'studio', revision: 2, bot: '编辑', project: 'weekly' };
const session: WorkbenchSessionRecord = { ...v, session:'s1', workspace:'studio', title:'改过名的对话', archived:false, created_at:1, updated_at:2 };
const row: Assignment = { ...v, target, workspace:'studio', session:'s1', submitted:true, run:'r1' };
const run: RunSummary = { ...v, run:'r1', session:'s1', source:'UserTurn', workspace:'studio', status:'Waiting', last_stream_seq:2, result:null };

test('assignment directory rejects duplicate and malformed source records', () => {
  assert.deepEqual(parseAssignments({ ...v, assignments: [row] }), [row]);
  for (const bad of [{ ...row, submitted:false }, { ...row,target:null }, { ...row,target:{ ...target, revision:0 } }]) {
    assert.throws(() => parseAssignments({ ...v, assignments:[bad] }));
  }
  assert.throws(() => parseAssignments({ ...v, assignments:[row, row] }));
  assert.throws(() => parseAssignments({ schema_version:2, assignments:[] }));
});
test('only an exact core run confirms assignment status even after renaming', () => {
  assert.equal(assignmentViews([row],[session],[run])[0].state,'待处理');
  assert.equal(assignmentViews([row],[session],[run])[0].session.title,session.title);
  assert.equal(assignmentViews([row],[{ ...session, workspace:'other' }],[run]).length,0);
  for (const mismatch of [{ workspace:'other' }, { source:'Tick' }, { session:'s2' }, { run:'r0' }]) {
    const view = assignmentViews([row],[session],[{ ...run,...mismatch }])[0];
    assert.equal(view.run,null);
    assert.equal(view.state,'状态待核实');
  }
  assert.equal(assignmentViews([{ ...row,run:null }],[session],[run])[0].state,'提交待核实');
  assert.equal(assignmentViews([{ ...row,run:null,submitted:false }],[session],[run])[0].state,'尚未发送');
  const archived = assignmentViews([row],[{ ...session,archived:true }],[run])[0];
  assert.equal(archived.session.archived,true);
});
test('multiline user input has a valid single-line title without changing the submitted body', async () => {
  const content = '第一段\n第二段\t第三段';
  assert.equal(conversationTitle(content),'第一段 第二段 第三段');
  assert.equal(conversationTitle('\u0000\r\n'),'新对话');
  assert.ok(new TextEncoder().encode(conversationTitle('𠀀'.repeat(99))).length <= 200);
  const calls: Record<string,unknown>[] = [];
  const api=new WorkbenchClient(async (url,options) => {
    calls.push(JSON.parse(String(options?.body)));
    return Response.json(String(url).endsWith('/sessions') ? { ...session,workspace:null } : 'r1');
  });
  await new ConversationCommands().submit(api,null,content,'profile');
  assert.equal(calls[0].title,conversationTitle(content));
  assert.equal(calls[1].input,content);
});
test('assignment creation survives lost receipt with the same target, key and scope for turns and first attachments', async () => {
  for (const upload of [false,true]) {
    const calls: { url:string; key:string | null; body:string }[] = [];
    const api = new WorkbenchClient(async (url,options) => {
      calls.push({ url:String(url),key:new Headers(options?.headers).get('Idempotency-Key'), body:String(options?.body) });
      if (calls.length === 1) throw Error('reply lost');
      if (calls.length === 2) return Response.json(session);
      return Response.json(upload ? { ...v, content_ref:'test' } : 'r1');
    });
    const commands = new ConversationCommands();
    const assignment = { target:{ ...target },title:'选题\n复核' };
    const send = () => upload ? commands.uploadFile(api,null,new File(['x'],'a.txt'),'studio',undefined,assignment)! :
      commands.submit(api,null,'原始任务','profile','studio',undefined,assignment)!;
    await assert.rejects(send());
    assignment.target.bot = '新角色';
    await send();
    assert.equal(calls[0].url,'/api/v1/workbench/assignments');
    assert.deepEqual(calls[0],calls[1]);
    const created=JSON.parse(calls[0].body);
    assert.equal(created.session.title,'选题 复核');
    assert.equal(created.session.command,calls[0].key);
    assert.equal(created.target.bot,'编辑');
    assert.equal(JSON.parse(calls[2].body).session,'s1');
    assert.equal(calls.length,3);
  }
});
test('definite assignment conflict releases a draft and never submits a run', async () => {
  let calls=0;
  const api=new WorkbenchClient(async () => { calls++; return Response.json({ ...v,code:'Conflict' },{status:409}); });
  const commands=new ConversationCommands();
  await assert.rejects(commands.submit(api,null,'任务','profile','studio',undefined,{target,title:'标题'})!,/重新交办/);
  assert.equal(calls,1);
  assert.equal(commands.pending,null);
});
