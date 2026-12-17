import type { WorkbenchClient } from './api/client.ts';
import type { AssignmentView } from './assignments.ts';
import type { Goal, Role } from './goal-workspaces.ts';
import { acceptedUserInput } from './conversation-view.ts';
import { emptyEvents, parseEvents, reduceEvents } from './events.ts';
import { isRecord, type BrainEvent } from './types.ts';

type CatalogReader = Pick<WorkbenchClient, 'productConfig' | 'mcpSettings' | 'pluginSettings' | 'channelSettings'>;
export const categories = ['技能', 'MCP 工具', '插件', '连接器'] as const;
type Category = typeof categories[number];
type Entry = { name: string; scope: string; enabled: boolean; details: string[] };
type Source = { active_revision: number; pending_restart: boolean; owner: string | null };
export type CatalogSection = { category: Category; revision: number; pending: boolean; entries: Entry[] };
export type Catalog = { sections: CatalogSection[]; missing: Category[] };

export function belongsToBot(row: AssignmentView, goal: Goal, role: Role) {
  const { item, session } = row;
  return goal.bots.includes(role) && item.session === session.session && session.workspace === goal.workspace &&
    item.workspace === goal.workspace && item.target.id === goal.id && item.target.bot === role.name &&
    item.target.revision >= (role.since_revision ?? 1) && item.target.revision <= goal.revision;
}

function section(category: Category, workspace: string, source: Source, entries: Entry[]) {
  const matched = entries.filter(({ scope }) => scope === workspace || scope.startsWith(workspace + '/') || scope.startsWith(workspace + ':'));
  return { owner: source.owner, view: { category, revision: source.active_revision, pending: source.pending_restart, entries: matched } };
}

export async function readCatalog(api: CatalogReader, workspace: string): Promise<Catalog> {
  const reads = [
    api.productConfig().then((c) => {
      if (!c.capabilities) throw Error();
      return section('技能', workspace, c, c.capabilities.skills.map((s) =>
        ({ name: s.id, enabled: s.enabled, scope: s.scope, details: [s.summary] })));
    }),
    api.mcpSettings().then((m) => {
      if (!m.available) throw Error();
      return section('MCP 工具', workspace, m, m.mcp_servers.map((s) =>
        ({ name: s.server_ref, enabled: s.enabled, scope: s.scope, details: s.allowlist.tools })));
    }),
    api.pluginSettings().then((p) => section('插件', workspace, p, p.plugins.map((s) =>
      ({ name: s.plugin_ref, enabled: s.enabled, scope: s.scope, details: [] })))),
    api.channelSettings().then((c) => section('连接器', workspace, c, c.channels.map((s) =>
      ({ name: s.connector_ref, enabled: s.enabled, scope: s.scope, details: [s.channel_ref, s.adapter_ref] })))),
  ];
  const results = await Promise.allSettled(reads);
  const sections: CatalogSection[] = [];
  const missing: Category[] = [];
  const owners = new Set<string>();
  results.forEach((result, index) => {
    if (result.status === 'rejected' || !result.value.owner) missing.push(categories[index]);
    else { owners.add(result.value.owner); sections.push(result.value.view); }
  });
  if (owners.size > 1) throw new Error('配置归属不一致，请重新读取。');
  return { sections, missing };
}

type Tone = 'normal' | 'blocked' | 'attention' | 'completed';
export type Fact = { seq: number; text: string; label: string; tone: Tone };
const policy = { Ask: '需要审批', Deny: '策略拒绝', Allow: '策略允许' };
const approvals = { Granted: '审批通过', Denied: '审批拒绝', Expired: '审批过期' };
const actions = {
  ActionPlanned: '动作已计划', ActionStarted: '动作开始', ActionCompleted: '动作完成',
  ActionFailed: '动作失败', ActionDenied: '动作被拒绝', ActionCancelled: '动作已取消', ActionOutcomeUnknown: '结果待核实',
};
const supported = new Set(['ToolCallProposed', 'ToolPolicyEvaluated', 'ApprovalRequested', 'ApprovalResolved',
  'SkillBodyLoaded', ...Object.keys(actions)]);
const invalid = () => new Error('运行记录不完整或归属已变更，请刷新交办。');

function name(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || /\p{Cc}/u.test(value)) throw invalid();
  return value;
}

function fact(event: BrainEvent): Fact[] {
  const { kind, payload, stream_seq: seq } = event;
  if (!supported.has(kind)) return [];
  if (!isRecord(payload) || Object.keys(payload).length !== 1) throw invalid();
  const value = payload[kind];
  if (!isRecord(value)) throw invalid();
  const line = (text: string, label = '', tone: Tone = 'normal'): Fact[] => [{ seq, text, label, tone }];
  switch (kind) {
    case 'SkillBodyLoaded': return line('加载技能', name(value.skill));
    case 'ToolCallProposed': return line('请求工具', name(value.tool));
    case 'ToolPolicyEvaluated': {
      const decision = name(value.decision);
      if (!Object.hasOwn(policy, decision)) throw invalid();
      return line(policy[decision as keyof typeof policy], '', decision === 'Deny' ? 'blocked' : decision === 'Ask' ? 'attention' : 'normal');
    }
    case 'ApprovalRequested': {
      const permissions = value.requested_permissions;
      if (!Array.isArray(permissions)) throw invalid();
      return line('发起审批', [name(value.approval_id), ...permissions.map(name)].join(' · '), 'attention');
    }
    case 'ApprovalResolved': {
      const outcome = name(value.outcome);
      if (!Object.hasOwn(approvals, outcome)) throw invalid();
      return line(approvals[outcome as keyof typeof approvals], name(value.approval_id), outcome === 'Granted' ? 'normal' : 'blocked');
    }
    default: {
      const backend = kind === 'ActionPlanned' || kind === 'ActionStarted' ? name(value.backend) + ' · ' : '';
      const tone = kind === 'ActionCompleted' ? 'completed' : kind === 'ActionOutcomeUnknown' ? 'attention' :
        ['ActionFailed', 'ActionDenied', 'ActionCancelled'].includes(kind) ? 'blocked' : 'normal';
      return line(actions[kind as keyof typeof actions], backend + name(value.intent_id), tone);
    }
  }
}

export async function readEvidence(api: Pick<WorkbenchClient, 'run' | 'events'>, goal: Goal, role: Role, row: AssignmentView, signal?: AbortSignal) {
  const id = row.item.run;
  if (!belongsToBot(row, goal, role) || !id || !row.item.submitted || row.run?.run !== id) throw invalid();
  const run = await api.run(id, signal);
  if (run.schema_version !== 1 || run.run !== id || run.session !== row.item.session || run.source !== 'UserTurn' ||
      run.workspace !== goal.workspace || !Number.isSafeInteger(run.last_stream_seq) || run.last_stream_seq < row.run.last_stream_seq) throw invalid();
  const stream = parseEvents(await api.events(id, 0, signal));
  const state = reduceEvents(emptyEvents(id), stream);
  if (state.gap || state.watermark < run.last_stream_seq || acceptedUserInput(state, run.session) === null) throw invalid();
  const binding = state.events.filter((e) => e.kind === 'SessionBound');
  if (binding.length > 1 || binding.some(({ payload }) => !isRecord(payload) || !isRecord(payload.SessionBound) ||
      payload.SessionBound.workspace !== goal.workspace)) throw invalid();
  return { watermark: state.watermark, facts: state.events.flatMap(fact) };
}
