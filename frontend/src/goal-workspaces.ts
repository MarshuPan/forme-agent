import { isRecord } from './types.ts';
import type { AssignmentTarget } from './assignments.ts';
import type { OrchestrationLedger, WorkspaceControlSnapshot, WorkspaceProject } from './types.ts';
import type { WorkbenchClient } from './api/client.ts';

export interface RoleProfile { schema_version: 1; soul: string; preferences: string }
export interface RoleControls { schema_version: 1; paused: boolean; action_limit: number | null; deliverable: string; profile?: RoleProfile }
export interface Role { schema_version: 1; name: string; duty: string; controls?: RoleControls; since_revision?: number }
export function roleControls(role: Role): RoleControls {
  return role.controls ?? { schema_version: 1, paused: false, action_limit: null, deliverable: '' };
}
export function limitLabel(role: Role) {
  const limit = roleControls(role).action_limit;
  return limit === null ? '沿用主脑预算' : limit === 0 ? '禁用工具动作' : `每轮最多 ${limit} 次动作`;
}
export interface GoalPlan { workflow: string; bots: Role[] }
export interface Goal extends GoalPlan {
  schema_version: 1; id: string; revision: number; workspace: string; name: string; goal: string; projects: string[];
}
export interface GoalDraft {
  workspace: string; text: string; label: string;
  plan?: { id: string; goal: string; workspace: string };
  target: AssignmentTarget | null;
}
export type GoalData = { ledger: OrchestrationLedger; status: WorkspaceControlSnapshot; scopes: string[] };
export const newGoal = (workspace: string): Goal => ({
  schema_version: 1, id: crypto.randomUUID(), revision: 0, workspace, name: '', goal: '', workflow: '', bots: [], projects: [],
});

function validText(value: unknown, limit: number, multiline = false): value is string {
  return typeof value === 'string' && value.trim() === value && new TextEncoder().encode(value).length <= limit &&
    !/\p{Cc}/u.test(multiline ? value.replaceAll('\n', '') : value);
}

function planError(plan: GoalPlan) {
  if (!validText(plan.workflow, 2400, true)) return '请缩短工作流程，最多 2400 字节。';
  if (!Array.isArray(plan.bots) || plan.bots.length > 16) return '最多可配置 16 个 Bot。';
  const names = new Set<string>();
  for (const bot of plan.bots) {
    if (bot?.schema_version !== 1 || !bot.name || !validText(bot.name, 96)) return '请填写 Bot 名称，最多 96 字节。';
    if (names.has(bot.name.toLowerCase())) return '同一工作区的 Bot 名称不能重复。';
    names.add(bot.name.toLowerCase());
    if (!bot.duty || !validText(bot.duty, 900, true)) return '请填写 Bot 职责，最多 900 字节。';
    const c = bot.controls;
    if (c?.profile !== undefined && (c.profile?.schema_version !== 1 || !validText(c.profile.soul, 900, true) ||
        !validText(c.profile.preferences, 900, true))) return '灵魂和工作偏好各限 900 字节。';
    if (c !== undefined && (c?.schema_version !== 1 || typeof c.paused !== 'boolean' || !validText(c.deliverable, 900, true) ||
        (c.action_limit !== null && (!Number.isInteger(c.action_limit) || c.action_limit < 0 || c.action_limit > 100)))) {
      return '交付要求最多 900 字节，每轮动作上限可留空或填写 0 至 100 的整数。';
    }
  }
  return '';
}

export function goalError(item: Goal) {
  if (item?.schema_version !== 1 || typeof item.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(item.id) ||
    !Number.isSafeInteger(item.revision) || item.revision < 0 || !item.workspace || !validText(item.workspace, 256)) return '工作区信息不完整。';
  if (!item.name || !validText(item.name, 120)) return '请填写工作区名称，最多 120 字节。';
  if (!item.goal || !validText(item.goal, 1200, true)) return '请填写长期目标，最多 1200 字节。';
  if (!Array.isArray(item.projects) || item.projects.length > 64 || new Set(item.projects).size !== item.projects.length ||
    item.projects.some((id) => !id || !validText(id, 256))) return '请选择最多 64 个不同项目。';
  const error = planError(item);
  if (error) return error;
  return item.bots.some(({ since_revision: since }) => since !== undefined &&
    (!Number.isSafeInteger(since) || since < 1 || since > item.revision)) ? 'Bot 版本不可用。' : '';
}

export function parseGoals(result: unknown): Goal[] {
  if (!isRecord(result) || result.schema_version !== 1 || !Array.isArray(result.goals) || result.goals.length > 64 ||
      result.goals.some((item) => goalError(item) || !item.revision) ||
      new Set(result.goals.map((item: Goal) => item.id)).size !== result.goals.length) throw new Error('工作区目录格式不兼容，请重新读取。');
  return result.goals;
}

export function parsePlan(value: string): GoalPlan {
  const invalid = new Error('建议格式不符。仅接受工作流程和 Bot 名称、职责。');
  let raw: unknown;
  try { raw = JSON.parse(value.trim().replace(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/i, '$1')); }
  catch { throw invalid; }
  if (!isRecord(raw) || Object.keys(raw).length !== 2 || typeof raw.workflow !== 'string' ||
      !raw.workflow.trim() || !Array.isArray(raw.bots) || raw.bots.length > 16) throw invalid;
  const plan: GoalPlan = { workflow: raw.workflow.trim(), bots: raw.bots.map((item) => {
    if (!isRecord(item) || Object.keys(item).length !== 2 || typeof item.name !== 'string' || typeof item.duty !== 'string') throw invalid;
    return { schema_version: 1, name: item.name.trim(), duty: item.duty.trim() };
  }) };
  const error = planError(plan);
  if (error) throw new Error(error);
  return plan;
}

export function mergePlan(goal: Goal, plan: GoalPlan): GoalPlan {
  const existing = new Map(goal.bots.map((role) => [role.name.trim().toLowerCase(), role]));
  const bots = [...goal.bots];
  for (const proposed of plan.bots) {
    const previous = existing.get(proposed.name.toLowerCase());
    if (previous) bots[bots.indexOf(previous)] = { ...previous, duty: proposed.duty };
    else bots.push(proposed);
  }
  if (bots.length > 16) throw new Error('合并后超过 16 个 Bot，请先精简团队。');
  return { bots, workflow: plan.workflow };
}

export function assignmentBudget(goal: Goal | undefined, workspace: string, target: AssignmentTarget) {
  if (!goal || goal.id !== target.id || goal.workspace !== workspace || goal.revision < target.revision ||
      (target.project && !goal.projects.includes(target.project))) throw new Error('此交办的工作区或项目已变更，仅可查阅。');
  if (!target.bot) return null;
  const role = goal.bots.find((r) => r.name === target.bot && (r.since_revision ?? 1) <= target.revision);
  if (!role) throw new Error('原 Bot 已移除或更名，仅可查阅。');
  const settings = roleControls(role);
  if (settings.paused) throw new Error('该 Bot 已暂停接单。');
  return settings.action_limit === null ? null : `units:${settings.action_limit}`;
}

export async function readGoalData(api: Pick<WorkbenchClient, 'projects' | 'projectStatus'>, home: string): Promise<GoalData> {
  const [ledger, status] = await Promise.all([api.projects(), api.projectStatus()]);
  if (ledger.revision !== status.revision) throw new Error('项目状态已变化，请刷新后再操作。');
  return { ledger, status, scopes: [...new Set([home, ...status.workspaces])] };
}

export function projectInScope(data: GoalData, workspace: string, id: string): WorkspaceProject | null {
  const project = data.ledger.projects[id];
  const controls = data.status.projects.filter((item) => item.project === id);
  if (!data.scopes.includes(workspace) || project?.reference !== id || project.workspace !== workspace ||
    controls.length !== 1 || controls[0].workspace !== workspace) return null;
  return project;
}

export function assertScope(data: GoalData, goal: Goal) {
  if (!data.scopes.includes(goal.workspace)) throw new Error('原工作范围已不可用。');
  if (goal.projects.some((id) => !projectInScope(data, goal.workspace, id))) throw new Error('项目已不可用或不在此范围，请重新选择。');
}

export function planDraft(item: Goal): GoalDraft {
  if (!item.goal.trim() || !validText(item.goal.trim(), 1200, true)) throw new Error('请先填写长期目标，最多 1200 字节。');
  return { label: '规划团队与工作流程', workspace: item.workspace, target: null,
    plan: { id: item.id, goal: item.goal.trim(), workspace: item.workspace },
    text: ['请为这个工作区设计一套轻量的协作方案，只给出建议，不执行任务。', item.goal.trim(),
      '给出必要的 Bot 分工，也可以只用项目。流程中写清工作步骤、复核时机与完成标准。',
      '只返回 JSON，格式为 {"workflow":"工作流程","bots":[{"name":"角色名","duty":"职责"}]}。'].join('\n') };
}

export type Suggestion = { source: NonNullable<GoalDraft['plan']>; answer: string };
export function matchesPlan(goal: Goal, source: Suggestion['source']) {
  return goal.id === source.id && goal.workspace === source.workspace && goal.goal.trim() === source.goal;
}

export function delegate(data: GoalData, item: Goal, bot?: Role, project?: string): GoalDraft {
  assertScope(data, item);
  if (!item.revision || (bot && !item.bots.includes(bot)) || (project && !item.projects.includes(project))) throw new Error('请重新选择 Bot 或项目。');
  const linked = project ? projectInScope(data, item.workspace, project) : null;
  if (bot?.controls?.paused) throw new Error('该 Bot 已暂停接单。');
  const label = [item.name, bot?.name, linked?.reference].filter(Boolean).join(' · ');
  const text = [label, '目标：' + item.goal, bot && '本次职责：' + bot.duty, linked && '项目：' + linked.summary,
    bot?.controls?.profile?.soul && '角色原则：' + bot.controls.profile.soul,
    bot?.controls?.profile?.preferences && '工作偏好：' + bot.controls.profile.preferences,
    item.workflow && '工作流程：' + item.workflow, bot?.controls?.deliverable && '交付要求：' + bot.controls.deliverable,
    '本次任务：'].filter(Boolean).join('\n');
  if (text.length > 5600) throw new Error('交办内容过长，请精简流程或项目说明。');
  return { workspace: item.workspace, label, text, target: {
    schema_version: 1, id: item.id, revision: item.revision, bot: bot?.name ?? null, project: project ?? null,
  } };
}

export async function verifyDraft(api: Pick<WorkbenchClient, 'projects' | 'projectStatus' | 'goals'>, home: string, draft: GoalDraft) {
  const data = await readGoalData(api, home);
  if (!data.scopes.includes(draft.workspace)) throw new Error('工作范围已失效，请返回工作区。');
  if (!draft.target) return;
  const { id, revision, project } = draft.target;
  const item = (await api.goals()).find((goal) => goal.id === id);
  if (!item || item.revision !== revision || item.workspace !== draft.workspace || (project && !item.projects.includes(project))) {
    throw new Error('工作区配置已变化，请刷新后重新交办。');
  }
  assertScope(data, item);
  return assignmentBudget(item, draft.workspace, draft.target);
}
