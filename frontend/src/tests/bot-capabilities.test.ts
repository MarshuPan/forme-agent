import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignmentViews, type Assignment } from '../assignments.ts';
import { belongsToBot, readCatalog, readEvidence } from '../bot-capabilities.ts';
import type { Goal } from '../goal-workspaces.ts';
import type { RunSummary } from '../types.ts';

const v = { schema_version: 1 as const };
const role = { ...v, name: '编辑', duty: '核对来源', since_revision: 2 };
const goal: Goal = { ...v, id: 'news', revision: 3, name: '编辑部', workspace: 'studio',
  goal: '周刊', bots: [role], projects: [], workflow: '' };
const session = { ...v, session: 's1', workspace: 'studio', title: '验证', archived: false, created_at: 1, updated_at: 2 };
const assignment: Assignment = { ...v, session: 's1', workspace: 'studio', submitted: true, run: 'r1',
  target: { ...v, id: 'news', revision: 2, bot: '编辑', project: null } };
const summary: RunSummary = { ...v, run: 'r1', session: 's1', source: 'UserTurn', workspace: 'studio',
  status: 'Complete', last_stream_seq: 2, result: null };
const row = assignmentViews([assignment], [session], [summary])[0];
const events: [string, unknown][] = [
  ['RunAccepted', { source: 'UserTurn', session_ref: 's1', input_ref: 'private-input' }],
  ['SessionBound', { workspace: 'studio' }],
  ['SkillBodyLoaded', { skill: 'fact-check' }],
  ['ToolCallProposed', { tool: 'index', args: { secret: 'private-key' } }],
  ['ToolPolicyEvaluated', { decision: 'Ask' }],
  ['ApprovalRequested', { approval_id: 'a', requested_permissions: ['read'], action_summary: 'private-summary' }],
  ['ApprovalResolved', { approval_id: 'a', outcome: 'Granted' }],
  ['ActionStarted', { backend: 'File', intent_id: 'one' }],
  ['ActionOutputDelta', { delta: 'private-output' }],
  ['ActionOutcomeUnknown', { intent_id: 'one' }],
  ['ActionDenied', { intent_id: 'two', reason: 'private-details' }],
];
function reader(stream = events, run = summary, omit = -1) {
  return { run: async () => run, events: async () => stream.map(([kind, payload], i) => i === omit ? '' :
    'data: ' + JSON.stringify({ ...v, run_id: 'r1', event_id: 'e' + i, stream_seq: i + 1, kind, payload: { [kind]: payload } }) + '\n\n').join('') };
}

test('only the same goal, scope and continuous role can inspect an assignment', async () => {
  assert.ok(belongsToBot(row, goal, role));
  for (const patch of [{ id: 'other' }, { bot: '作者' }, { revision: 1 }, { revision: 4 }]) {
    const other = { ...row, item: { ...assignment, target: { ...assignment.target, ...patch } } };
    assert.equal(belongsToBot(other, goal, role), false);
    await assert.rejects(readEvidence(reader(), goal, role, other));
  }
  assert.equal(belongsToBot({ ...row, session: { ...session, workspace: 'elsewhere' } }, goal, role), false);
});

test('the evidence view separates permission decisions from actual effects and drops private fields', async () => {
  const evidence = await readEvidence(reader(), goal, role, row);
  assert.equal(evidence.watermark, 11);
  assert.deepEqual(evidence.facts.map((f) => f.seq), [3,4,5,6,7,8,10,11]);
  assert.deepEqual(evidence.facts.slice(-4).map((f) => f.text), ['审批通过', '动作开始', '结果待核实', '动作被拒绝']);
  assert.doesNotMatch(JSON.stringify(evidence), /private|动作完成/);
  assert.deepEqual((await readEvidence(reader(events.slice(0, 2)), goal, role, row)).facts, []);
});

test('missing, stale, malformed and cross-session execution evidence cannot appear as verified', async () => {
  for (const patch of [{ workspace: 'other' }, { session: 's2' }, { run: 'r2' }, { source: 'Scheduler' },
    { last_stream_seq: 12 }, { last_stream_seq: 1 }]) {
    await assert.rejects(readEvidence(reader(events, { ...summary, ...patch }), goal, role, row));
  }
  await assert.rejects(readEvidence(reader(events, summary, 3), goal, role, row));
  await assert.rejects(readEvidence(reader([events[0], ['SessionBound', { workspace: 'other' }]]), goal, role, row));
  await assert.rejects(readEvidence(reader([...events, ['ApprovalResolved', { outcome: 'yes' }]]), goal, role, row));
});

function settings(owner = 'owner') {
  const source = { ...v, active_revision: 2, pending_restart: true, owner: 'owner', configured: true };
  const server = { ...v, program_ref: 'private-program', enabled: true, trust: 'owner_input' as const, timeout: 100, output_budget: 100,
    allowlist: { ...v, tools: ['read'], resources: ['private-resource'] } };
  return {
    productConfig: async (): Promise<never> => { throw Error('offline'); },
    mcpSettings: async () => ({ ...source, available: true, mcp_servers: ['studio', 'studio:local', 'studio/team', 'studio2', 'elsewhere']
      .map((scope) => ({ ...server, scope, server_ref: 'index-' + scope })) }),
    pluginSettings: async () => ({ ...source, owner, sources: [], sources_available: true, plugins: [] }),
    channelSettings: async () => ({ ...source, sources: [], sources_available: false, channels: [
      { ...v, channel_ref: 'digest', adapter_ref: 'text' as const, connector_ref: 'mailbox', scope: 'studio',
        enabled: false, participant_binding: 'private-participant', credential_ref: 'private-credential' },
    ] }),
  };
}
test('catalog filters sibling scopes, drops credential and resource fields and keeps partial reads distinct', async () => {
  const catalog = await readCatalog(settings(), 'studio');
  assert.deepEqual(catalog.missing, ['技能']);
  assert.deepEqual(catalog.sections[0].entries.map((s) => s.scope), ['studio', 'studio:local', 'studio/team']);
  assert.ok(catalog.sections[0].pending);
  assert.deepEqual(catalog.sections[0].entries[0].details, ['read']);
  assert.equal(catalog.sections[1].entries.length, 0);
  assert.equal(catalog.sections[2].entries[0].enabled, false);
  assert.doesNotMatch(JSON.stringify(catalog), /private/);
});
test('catalog refuses to merge settings from different owners', async () => {
  await assert.rejects(readCatalog(settings('different'), 'studio'), /归属/);
});
