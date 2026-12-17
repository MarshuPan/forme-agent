import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkbenchClient } from '../api/client.ts';
import type { Goal } from '../goal-workspaces.ts';
import type { ScheduledJob } from '../types.ts';
import { localTime, mayCancel, planState, readReport, rolePlans, submitPlan, type PlanCommand } from '../bot-plans.ts';

const v = { schema_version: 1 as const };
const role = { ...v, name: '编辑', duty: '核实' };
const goal: Goal = { ...v, id: 'weekly', workspace: 'home', revision: 2, name: '周报', goal: '周一发布',
  workflow: '', bots: [role], projects: [] };
const plan: PlanCommand = { ...v, command: 'bot-plan:id', revision: 2, at: Date.now() + 600_000, session: 's',
  note: '第一项\n关注内容：第二项', kind: 'Memory' };
const envelope = { ...v, budget: 'units:0', scope: 'home', approval_rule: 'Deny',
  capability: { ...v, permissions: [], capabilities: [] } };
const binding = { ...v, session: 's', budget: 'units:0', envelope };
const job: ScheduledJob = { ...v, binding, intention: { ...v, id: plan.command, trigger: { At: plan.at },
  seed: JSON.stringify(plan), state: 'Pending', expires_at: plan.at + 3600000 }, lease_until: null, run: null,
  run_status: null, manual_review: false };
const sessions = new Set(['s']);
const project = (items: ScheduledJob[]) => rolePlans(items, 'home', sessions);

test('a scheduled analysis retains local minutes, multiline input, scope and zero-tool policy', () => {
  assert.equal(new Date(localTime(plan.at)).getTime(), Math.floor(plan.at / 60000) * 60000);
  const [row] = project([job]);
  assert.equal(row.note, plan.note);
  assert.equal(row.kind, 'Memory');
  assert.equal(planState(row), '待触发');
  assert.ok(mayCancel(row));
  assert.equal(project([{ ...job, binding: { ...binding, session: 'other' } }]).length, 0);
  for (const changed of [{ ...envelope, scope: 'other' }, { ...envelope, approval_rule: 'Allow' },
    { ...envelope, budget: 'units:1' }, { ...envelope, capability: { ...v, permissions: ['send'], capabilities: [] } }]) {
    assert.throws(() => project([{ ...job, binding: { ...binding, envelope: changed } }]));
  }
  assert.throws(() => project([job, job]));
  for (const patch of [{ review: true }, { leased: true }, { state: 'Expired' }, { state: 'Cancelled' }, { run: 'r' }]) {
    assert.equal(mayCancel({ ...row, ...patch }), false);
  }
});

test('a lost schedule response is recovered by reading the original intention, never a second POST', async () => {
  let writes = 0;
  const api = new WorkbenchClient(async (path, init) => {
    if (path === '/api/v1/brain/jobs') return Response.json(writes ? [job] : []);
    assert.equal(path, '/api/v1/brain/workbench/bot-plans');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), plan.command);
    assert.deepEqual(JSON.parse(String(init?.body)), plan);
    writes++; throw Error('offline');
  });
  await assert.rejects(submitPlan(api, goal, role, plan));
  await submitPlan(api, goal, role, plan);
  await assert.rejects(submitPlan(api, goal, role, { ...plan, note: 'other' }));
  await assert.rejects(submitPlan(api, goal, role, { ...plan, session: 'elsewhere' }));
  assert.equal(writes, 1);
});

test('independent schedule binds the original assignment, refuses stale roles and detects mismatched receipts', async () => {
  let writes = 0;
  const api = new WorkbenchClient(async (path, init) => {
    if (path === '/api/v1/brain/jobs') return Response.json([]);
    const body = JSON.parse(String(init?.body)); writes++;
    if (path === '/api/v1/workbench/assignments') {
      assert.equal(body.target.bot, role.name);
      assert.equal(body.session.command, 'session-' + plan.command);
      return Response.json({ ...v, session: 's', workspace: goal.workspace });
    }
    assert.deepEqual(body, plan);
    return Response.json('bot-plan:different');
  });
  await assert.rejects(submitPlan(api, goal, role, { ...plan, revision: 1 }));
  await assert.rejects(submitPlan(api, goal, role, { ...plan, session: '' }), /回执/);
  assert.equal(writes, 2);
});

test('report requires the completed schedule run in the bound session and workspace', async () => {
  const [row] = project([{ ...job, run: 'r', run_status: 'Complete' }]);
  const run = { ...v, run: 'r', session: 's', workspace: 'home', source: 'Schedule', status: 'Complete' as const,
    result: null, last_stream_seq: 5 };
  const api = { run: async () => run, answer: async () => ({ ...v, run: 'r', answer: '复盘报告' }) };
  assert.equal(await readReport(api, 'home', row), '复盘报告');
  for (const change of [{ session: 'elsewhere' }, { source: 'UserTurn' }, { workspace: 'other' }]) {
    await assert.rejects(readReport({ ...api, run: async () => ({ ...run, ...change }) }, 'home', row));
  }
  await assert.rejects(readReport(api, 'home', { ...row, review: true }));
  await assert.rejects(readReport({ ...api, answer: async () => ({ ...v, run: 'other', answer: '串单' }) }, 'home', row));
});
