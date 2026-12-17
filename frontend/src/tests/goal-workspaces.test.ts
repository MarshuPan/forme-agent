import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkbenchClient } from '../api/client.ts';
import { ConversationCommands } from '../conversation.ts';
import { ExactOperation } from '../exact-operation.ts';
import { assertScope, delegate, goalError, newGoal, parseGoals, parsePlan, planDraft, projectInScope, readGoalData, verifyDraft } from '../goal-workspaces.ts';
import { assignmentBudget, matchesPlan, mergePlan, type Goal } from '../goal-workspaces.ts';

const bot = { schema_version: 1 as const, name: '审校', duty: '复核出处' };
const studio: Goal = { ...newGoal('w'), revision: 1, name: '写作', goal: '每周发一篇', workflow: '交叉验证', bots: [bot], projects: ['p'] };
const project = { schema_version: 1, reference: 'p', workspace: 'w', summary: '专栏' };
const ledger = { schema_version: 1, revision: 2, projects: { p: project } };
const status = { schema_version: 1, revision: 2, workspaces: ['w','charter-only'], projects: [{ project:'p', workspace:'w' }] };
const list = { schema_version: 1, goals: [studio] };

test('bot profiles retain owner controls on import and enforce role continuity on follow-ups', async () => {
  const controls = { schema_version: 1 as const, action_limit: 0, deliverable: '提供原始链接', paused: false,
    profile: { schema_version: 1 as const, soul: '先求证', preferences: '结论在前' } };
  const role = { ...bot, controls };
  const goal = { ...studio, bots: [role] };
  const api = apiWith(status, { ...list, goals: [goal] });
  const data = await readGoalData(api, 'home');
  const draft = delegate(data, goal, role, 'p');
  assert.match(draft.text, /交付要求：提供原始链接/);
  assert.match(draft.text, /角色原则：先求证/);
  assert.match(draft.text, /工作偏好：结论在前/);
  const bad = structuredClone(goal);
  bad.bots[0].controls.profile.preferences = '字'.repeat(301);
  assert.match(goalError(bad), /偏好/);
  assert.equal(await verifyDraft(api, 'home', draft), 'units:0');
  const target = draft.target!;
  assert.equal(assignmentBudget(studio, 'w', target), null);
  assert.equal(assignmentBudget(goal, 'w', { ...target, bot: null }), null);
  assert.throws(() => assignmentBudget(goal, 'other', target), /变更/);
  assert.throws(() => assignmentBudget({ ...goal, revision: 2, bots: [{ ...role, since_revision: 2 }] }, 'w', target), /移除/);
  controls.paused = true;
  assert.throws(() => delegate(data, goal, role), /暂停/);
  assert.throws(() => assignmentBudget(goal, 'w', target), /暂停/);
  assert.throws(() => parsePlan(JSON.stringify({ workflow: '试运行', bots: [{ name: bot.name, duty: bot.duty, controls }] })));
  const merged = mergePlan(goal, { workflow: '复核', bots: [{ ...bot, duty: '标注来源' }, { ...bot, name: '编辑' }] });
  assert.equal(merged.bots[0].controls?.paused, true);
  assert.deepEqual(merged.bots[0].controls?.profile, controls.profile);
  assert.equal(merged.bots[0].duty, '标注来源');
  assert.equal(mergePlan(goal, { workflow: '调整', bots: [] }).bots[0], role);
  for (const value of [-1, 101, 1.2]) {
    assert.ok(goalError({ ...goal, bots: [{ ...role, controls: { ...controls, action_limit: value } }] }));
  }
});

test('a lost reply reuses the original budget and a definite pre-admission refusal unlocks a new attempt', async () => {
  const commands = new ConversationCommands();
  const bodies: { budget: string; idempotency_key: string }[] = [];
  const api = new WorkbenchClient(async (_, request) => {
    bodies.push(JSON.parse(String(request?.body)));
    if (bodies.length === 1) throw new Error('offline');
    if (bodies.length === 3) return Response.json({ schema_version: 1, code: 'AssignmentRestricted', safe_message: 'paused' }, { status: 409 });
    return Response.json('run');
  });
  const send = (budget: string) => commands.submit(api, 'session', 'follow up', 'agent', 'w', async () => budget)!;
  await assert.rejects(send('units:2'));
  assert.equal(commands.pending, 'turn');
  await send('units:6');
  assert.deepEqual(bodies[0], bodies[1]);
  assert.equal(bodies[1].budget, 'units:2');
  await assert.rejects(send('units:3'));
  assert.equal(commands.pending, null);
  await send('units:0');
  assert.notEqual(bodies[2].idempotency_key, bodies[3].idempotency_key);
  assert.equal(bodies[3].budget, 'units:0');
});
function apiWith(s = status, goals = list) {
  return new WorkbenchClient(async (url) => Response.json(String(url).endsWith('/status') ? s : String(url).endsWith('/goals') ? goals : ledger));
}

test('bound drafts cover independent roles, direct projects and combined delegation without an implicit grant', async () => {
  const data = await readGoalData(apiWith(), 'home');
  assert.deepEqual(data.scopes, ['home','w','charter-only']);
  const independent = delegate(data, { ...studio, projects: [] }, bot);
  assert.match(independent.text, /审校/);
  assert.doesNotMatch(independent.text, /专栏/);
  const direct = delegate(data, { ...studio, bots: [] }, undefined, 'p');
  assert.doesNotMatch(direct.text, /审校/);
  const joint = delegate(data, studio, bot, 'p');
  assert.match(joint.text, /复核出处/);
  assert.match(joint.text, /专栏/);
  assert.match(joint.text, /交叉验证/);
  assert.throws(() => delegate(data, studio, { ...bot, duty: 'unrelated' }));
  await verifyDraft(apiWith(), 'home', joint);
  await assert.rejects(verifyDraft(apiWith(status, { ...list, goals: [{ ...studio, revision: 2 }] }), 'home', joint), /配置已变化/);
  await assert.rejects(verifyDraft(apiWith({ ...status, workspaces: [] }), 'home', planDraft(studio)), /失效/);
  await assert.rejects(readGoalData(apiWith({ ...status, revision: 3 }), 'home'), /已变化/);
});

test('stale, duplicate and cross-scope projections cannot dispatch', async () => {
  for (const projects of [[], [...status.projects, ...status.projects], [{ project:'p', workspace:'other' }]]) {
    const data = await readGoalData(apiWith({ ...status, projects }), 'home');
    assert.equal(projectInScope(data, 'w', 'p'), null);
    assert.throws(() => assertScope(data, studio));
    assert.throws(() => delegate(data, studio, bot, 'p'));
  }
});
test('plan import is strictly limited to workflow and role drafts', () => {
  const source = planDraft(studio).plan!;
  assert.ok(matchesPlan(studio, source));
  for (const update of [{ id: 'other' }, { workspace:'other' }, { goal:'另一目标' }]) {
    assert.equal(matchesPlan({ ...studio, ...update }, source), false);
  }
  const plan = { workflow: '双人复核', bots: [{ name: bot.name, duty: bot.duty }] };
  assert.deepEqual(parsePlan('```json\n' + JSON.stringify(plan) + '\n```'), { workflow: '双人复核', bots: [bot] });
  for (const invalid of ['{}', 'not JSON', ...[{ ...plan, workspace:'x' }, { ...plan, projects:['p'] },
    { ...plan, bots: [{ ...plan.bots[0], permission:'admin' }] }, { ...plan, bots: [...plan.bots, ...plan.bots] }].map((v) => JSON.stringify(v))]) {
    assert.throws(() => parsePlan(invalid));
  }
  assert.equal(goalError(studio), '');
  assert.ok(goalError({ ...studio, name:'目'.repeat(41) }));
  assert.ok(goalError({ ...studio, bots: Array(17).fill(bot) }));
  assert.deepEqual(parseGoals({ schema_version: 1, goals: [] }), []);
  assert.throws(() => parseGoals({ ...list, goals: [studio, studio] }));
  assert.throws(() => parseGoals({ ...list, goals: [{ ...studio, revision:0 }] }));
});

test('read is GET only, lost save and mismatched receipt replay the exact same request', async () => {
  const writes: string[] = [];
  const api = new WorkbenchClient(async (path, request) => {
    assert.equal(path, '/api/v1/workbench/goals');
    if (request?.method === 'GET') return Response.json(list);
    assert.equal(request?.method, 'PUT');
    assert.equal(new Headers(request.headers).get('Idempotency-Key'), 'goal:one');
    writes.push(String(request.body));
    if (writes.length === 1) throw Error();
    return Response.json({ schema_version:1, id:studio.id, revision:writes.length === 2 ? 7 : 2, command:'goal:one' });
  });
  const mutation = new ExactOperation<Goal>();
  const write = () => mutation.run(() => ({key:'goal:one', payload:studio}), (request) => api.saveGoal(request.payload, request.key));
  await assert.rejects(write());
  await api.goals();
  assert.equal(writes.length, 1);
  await assert.rejects(write(), /回执/);
  await write();
  assert.equal(writes.length, 3);
  assert.equal(new Set(writes).size, 1);
  assert.equal(mutation.pending, false);
});

test('first turn and first attachment retain their scope after lost replies and navigation', async () => {
  for (const upload of [true, false]) {
    const bodies: Record<string, unknown>[] = [];
    const api = new WorkbenchClient(async (url, request) => {
      const body = JSON.parse(String(request?.body)); bodies.push(body);
      if (bodies.length === 1) throw Error();
      if (String(url).endsWith('/sessions')) return Response.json({ schema_version: 1, session:'kept', workspace:body.workspace });
      return Response.json(upload ? { schema_version:1 } : 'run');
    });
    const commands = new ConversationCommands();
    const attempt = (scope: string) => upload ? commands.uploadFile(api, null, new File(['example'], 'notes.txt'), scope)! :
      commands.submit(api, null, 'draft', 'profile', scope)!;
    await assert.rejects(attempt('charter-only'));
    await attempt('other');
    assert.deepEqual(bodies[0], bodies[1]);
    assert.equal(bodies[1].workspace, 'charter-only');
    assert.equal(bodies[2].session, 'kept');
    if (upload) assert.equal(bodies[2].workspace, 'charter-only');
  }
});

test('scope mismatch, failed revalidation and signing out while reading never start a run', async () => {
  let requests = 0;
  const api = new WorkbenchClient(async () => {
    requests++; return Response.json({ schema_version:1, session:'x', workspace:'wrong' });
  });
  const commands = new ConversationCommands();
  await assert.rejects(commands.submit(api, null, 'draft', 'profile', 'w', async () => { throw Error('expired'); })!, /expired/);
  assert.equal(commands.pending, null);
  const pending = commands.submit(api, null, 'draft', 'profile', 'w', async () => { commands.dispose(); });
  await assert.rejects(pending!, /退出/);
  assert.equal(requests, 0);
  await assert.rejects(new ConversationCommands().submit(api, null, 'draft', 'profile', 'w')!, /工作范围/);
  assert.equal(requests, 1);
});
