import type { WorkbenchClient } from './api/client.ts';
import { conversationTitle } from './assignments.ts';
import type { Goal, Role } from './goal-workspaces.ts';
import { isRecord, type ScheduledJob } from './types.ts';
import { groupPlans, readSeries, samePlan, slotId, type Series } from './plan-series.ts';

export type PlanKind = 'Review' | 'Memory';
export type PlanCommand = { schema_version: 1; command: string; session: string; revision: number; kind: PlanKind; at: number; note: string; series?: Series };
export type Plan = {
  series?: Series;
  id: string; session: string; at: number; expires: number; note: string; kind: PlanKind;
  state: string; run: string | null; status: string | null; review: boolean; leased: boolean; revision: number;
};
export const planType = { Review: '定时复盘', Memory: '记忆整理' };
const states = new Map([['Pending','待触发'],['Fired','已触发'],['Done','已结束'],['Expired','已过期'],['Cancelled','已取消']]);
const status = new Map([['Accepted','已接收'],['Running','分析中'],['Waiting','等待处理'],['Complete','报告已生成'],
  ['Failed','运行失败'],['Aborted','运行已停止'],['Limited','达到运行边界']]);

export function localTime(time: number) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}

export function planState(plan: Plan) {
  if (plan.review) return '需人工核实';
  if (plan.run) return status.get(plan.status ?? '') ?? '运行待核实';
  if (plan.leased) return '已领取';
  return states.get(plan.state) ?? '状态待核实';
}

export function mayCancel(p: Plan) {
  return !p.review && !p.leased && !p.run && p.state === 'Pending';
}

export function rolePlans(jobs: ScheduledJob[], workspace: string, sessions: Set<string>): Plan[] {
  const plans: Plan[] = [];
  const seen = new Set<string>();
  for (const job of jobs) {
    const i = job.intention, b = job.binding;
    if (!isRecord(i) || typeof i.id !== 'string' || !i.id.startsWith('bot-plan:') ||
        !isRecord(b) || typeof b.session !== 'string' || !sessions.has(b.session)) continue;
    const invalid = new Error('计划归属或执行限制无法核实。');
    if (!isRecord(b.envelope) || b.envelope.scope !== workspace || b.budget !== 'units:0' ||
        b.envelope.budget !== 'units:0' || b.envelope.approval_rule !== 'Deny' ||
        !isRecord(b.envelope.capability) || !Array.isArray(b.envelope.capability.permissions) || b.envelope.capability.permissions.length ||
        !Array.isArray(b.envelope.capability.capabilities) || b.envelope.capability.capabilities.length ||
        i.schema_version !== 1 || b.schema_version !== 1 || job.schema_version !== 1 || seen.has(i.id) ||
        !isRecord(i.trigger) || typeof i.trigger.At !== 'number' || !Number.isSafeInteger(i.trigger.At) ||
        typeof i.expires_at !== 'number' || i.expires_at !== i.trigger.At + 3600000 ||
        typeof i.state !== 'string' || !states.has(i.state) || typeof i.seed !== 'string' ||
        typeof job.manual_review !== 'boolean' || (job.run !== null && (typeof job.run !== 'string' || !job.run))) throw invalid;
    let seed: unknown;
    try { seed = JSON.parse(i.seed); } catch { throw invalid; }
    if (!isRecord(seed) || seed.schema_version !== 1 || (seed.kind !== 'Review' && seed.kind !== 'Memory') ||
        typeof seed.note !== 'string' || !seed.note.trim() || typeof seed.revision !== 'number' ||
        !Number.isSafeInteger(seed.revision) || seed.revision < 1) throw invalid;
    seen.add(i.id);
    plans.push({ id: i.id, at: i.trigger.At, expires: i.expires_at, session: b.session, note: seed.note, revision: seed.revision,
      series: readSeries(seed.series, i.id, i.trigger.At), kind: seed.kind, state: i.state, run: job.run,
      status: job.run_status, review: job.manual_review, leased: job.lease_until !== null });
  }
  groupPlans(plans);
  return plans.sort((a,b) => Number(mayCancel(b)) - Number(mayCancel(a)) || (mayCancel(a) ? a.at - b.at : b.at - a.at));
}

export async function submitPlan(api: Pick<WorkbenchClient, 'createAssignment' | 'jobs' | 'scheduleBot'>,
  goal: Goal, role: Role, plan: PlanCommand) {
  if (!goal.bots.includes(role) || role.controls?.paused || goal.revision !== plan.revision) throw new Error('此 Bot 当前不能安排任务。');
  let session = plan.session;
  if (!session) {
    const record = await api.createAssignment(conversationTitle(planType[plan.kind] + ' · ' + plan.note),
      goal.workspace, 'session-' + plan.command, { schema_version: 1, id: goal.id, revision: goal.revision, bot: role.name, project: null });
    if (!record.session || record.workspace !== goal.workspace) throw new Error('交办会话不一致。');
    session = record.session;
  }
  const series = plan.series;
  if (series && (series.id !== plan.command || series.times[0] !== plan.at)) throw new Error('周期计划起点不一致。');
  if (series) readSeries(series, slotId(series, 0), plan.at);
  const jobs = await api.jobs();
  const saved = rolePlans(jobs, goal.workspace, new Set([session]));
  const commands = (series?.times ?? [plan.at]).map((at,index) => ({
    ...plan, session, at, command: series ? slotId(series,index) : plan.command,
  }));
  // Compare every known slot before writing the first missing one.
  const missing = commands.filter((entry) => {
    if (!jobs.some((j) => isRecord(j.intention) && j.intention.id === entry.command)) return true;
    const previous = saved.find((p) => p.id === entry.command);
    if (!previous || !samePlan(previous, entry) || previous.at !== entry.at) throw new Error('计划与原命令不一致。');
    return false;
  });
  let skipped = 0;
  for (const entry of missing) {
    if (entry.at <= Date.now()) { skipped++; continue; }
    await api.scheduleBot(entry);
  }
  return { registered: commands.length - skipped, skipped };
}

export async function cancelRemaining(api: Pick<WorkbenchClient, 'jobs' | 'cancelJob'>, workspace: string, confirmed: Plan[]) {
  const first = confirmed[0];
  if (!first?.series || confirmed.some((p) => p.series?.id !== first.series?.id || p.session !== first.session || !mayCancel(p)))
    throw new Error('请重新核对待取消的计划。');
  const latest = rolePlans(await api.jobs(), workspace, new Set([first.session]));
  const current = confirmed.map((item) => {
    const match = latest.find((p) => p.id === item.id);
    if (!match || match.at !== item.at || !samePlan(match, { ...item, command: item.id, schema_version: 1 }))
      throw new Error('计划已变动，请重新读取。');
    return match;
  });
  let cancelled = 0;
  for (const item of current.filter(mayCancel)) {
    await api.cancelJob(item.id, 'cancel-' + item.id);
    cancelled++;
  }
  return cancelled;
}

export async function readReport(api: Pick<WorkbenchClient, 'run' | 'answer'>, workspace: string, plan: Plan) {
  const id = plan.run;
  if (!id || plan.status !== 'Complete' || plan.review) throw new Error('报告暂不可读。');
  const run = await api.run(id);
  if (run.run !== id || run.session !== plan.session || run.workspace !== workspace ||
      run.source !== 'Schedule' || run.status !== 'Complete') throw new Error('报告与交办不匹配。');
  const output = await api.answer(id);
  if (output.run !== id || !output.answer) throw new Error('本次运行暂无可读报告。');
  return output.answer;
}
