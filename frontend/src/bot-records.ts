import type { WorkbenchClient } from './api/client.ts';
import { belongsToBot } from './bot-capabilities.ts';
import { rolePlans, type Plan } from './bot-plans.ts';
import type { AssignmentView } from './assignments.ts';
import type { Goal, Role } from './goal-workspaces.ts';
import { emptyEvents, parseEvents, reduceEvents } from './events.ts';
import { isRecord, type BrainEvent, type RunSummary, type ScheduledJob } from './types.ts';
import type { WorkbenchSnapshot } from './workbench.ts';

export interface Activity { row: AssignmentView; run: RunSummary; plan?: Plan }
export const runLabels = { Accepted: '已接收', Running: '进行中', Complete: '已结束', Waiting: '待处理',
  Failed: '失败', Limited: '已达上限', Aborted: '已停止' };
const invalid = () => new Error('运行归属或证据不一致，请重新读取。');

export function botActivity(goal: Goal, role: Role, history: AssignmentView[], runs: RunSummary[], jobs: ScheduledJob[]) {
  const rows = history.filter((row) => belongsToBot(row, goal, role));
  const owned = new Map(rows.map(row => [row.item.session, row]));
  if (owned.size !== rows.length) throw invalid();
  const scheduled = new Map<string, Plan>();
  for (const plan of rolePlans(jobs, goal.workspace, new Set(owned.keys()))) {
    if (!plan.run) continue;
    if (scheduled.has(plan.run)) throw invalid();
    scheduled.set(plan.run, plan);
  }
  const seen = new Set<string>();
  const entries: Activity[] = [];
  for (const run of runs) {
    if (!run.run || seen.has(run.run)) throw invalid();
    seen.add(run.run);
    const row = owned.get(run.session);
    if (!row) continue;
    if (run.schema_version !== 1 || run.workspace !== goal.workspace || !Object.hasOwn(runLabels, run.status) ||
        !Number.isSafeInteger(run.last_stream_seq) || run.last_stream_seq < 1) throw invalid();
    const plan = scheduled.get(run.run);
    if (plan && (plan.session !== run.session || run.source !== 'Schedule')) throw invalid();
    if (run.source === 'UserTurn' && row.item.submitted) entries.push({ row, run });
    if (run.source === 'Schedule' && plan) entries.push({ row, run, plan });
  }
  return entries;
}

export function scopedItems(page: WorkbenchSnapshot, entries: Activity[], workspace: string,
  section: 'Memory' | 'Cognition', offset: number, digest: string | null) {
  const sources = new Set(entries.filter(e => !e.plan?.review && e.run.workspace === workspace).map(e => e.run.run));
  if (page.schema_version !== 1 || page.section !== section || !page.digest || (digest && page.digest !== digest) ||
      page.offset !== offset || !Array.isArray(page.items) || !Number.isSafeInteger(page.total) ||
      page.total < offset + page.items.length ||
      (page.next_offset === null ? offset + page.items.length !== page.total :
        page.next_offset !== offset + page.items.length || page.next_offset <= offset || page.next_offset >= page.total)) throw invalid();
  return page.items.filter((item) => {
    if (!sources.has(item.origin_run ?? item.run) || !(item.scope === workspace || item.scope?.startsWith(workspace + '/'))) return false;
    if (item.origin_run && (item.scope !== workspace || !item.event.startsWith('report-excerpt:') ||
        !['Memory','Candidate'].includes(item.kind))) throw invalid();
    if (item.schema_version !== 1 || !item.id || !item.event || !Number.isSafeInteger(item.stream_seq) || item.stream_seq < 1 ||
        !Array.isArray(item.evidence) || !Array.isArray(item.derived) || !Array.isArray(item.reviews) ||
        (item.reviews.length && (item.kind !== 'Candidate' || !item.reviews.every(d => (
          item.state === 'Candidate' ? ['Promote','Reject','Downgrade'].includes(d) :
          item.state === 'Downgraded' ? d === 'Promote' :
          item.state === 'Promoted' && ['Retract','Downgrade'].includes(d)))))) throw invalid();
    return true;
  });
}

type Fact = { seq: number; label: string; detail: string; attention: boolean };
const field = (value: unknown) => typeof value === 'string' && value.trim() ? value : '';
export function actionLedger(events: BrainEvent[]) {
  const requests = new Map<string, Record<string, unknown>>();
  const grants = new Map<string, string>();
  const placements = new Map<string, string>();
  const unknowns = new Map<string, Fact>();
  const facts: Fact[] = [];
  // Federation records the plan before requesting consent. Never associate a
  // digest-only grant when the same digest and scope have more than one match.
  const plans = new Map<string, number>(), asks = new Map<string, number>();
  const key = (x: Record<string, unknown>) => field(x.plan_digest) && field(x.scope)
    ? JSON.stringify([x.plan_digest,x.scope]) : '';
  const remote = new Map<string, { intent: string }>();
  for (const {kind,payload} of events) {
    const x = isRecord(payload) && payload[kind];
    if (!isRecord(x) || !key(x)) continue;
    const map = kind === 'ApprovalRequested' ? asks : kind === 'ActionPlanned' ? plans : null;
    if (map) map.set(key(x),(map.get(key(x)) ?? 0) + 1);
  }
  for (const event of events) {
    const { kind, payload, stream_seq: seq } = event;
    if (!isRecord(payload) || !Object.hasOwn(payload, kind)) continue;
    const x = payload[kind];
    if (!isRecord(x)) continue;
    const push = (label: string, parts: string[], attention = false) => {
      facts.push({ seq, label, detail: parts.filter(Boolean).join(' · '), attention });
    };
    const approval = field(x.approval_id);
    const intent = field(x.intent_id);
    if (kind === 'ApprovalRequested') {
      if (!approval || requests.has(approval)) throw invalid();
      requests.set(approval, x);
      push('请求审批', [approval, field(x.scope), ...(Array.isArray(x.requested_permissions) ? x.requested_permissions.map(field) : [])]);
    } else if (kind === 'ApprovalResolved') {
      if (!requests.has(approval) || grants.has(approval)) throw invalid();
      grants.set(approval, field(x.outcome));
      const request = requests.get(approval)!;
      const match = remote.get(key(request));
      const resolved = match && x.outcome === 'Granted' && plans.get(key(request)) === 1 && asks.get(key(request)) === 1;
      push(resolved ? '审批与远端动作匹配' : x.outcome === 'Granted' ? '已批准' : '未获批准',
        [approval, field(x.outcome), ...(resolved ? [match.intent, field(request.scope),
          ...(Array.isArray(request.requested_permissions) ? request.requested_permissions.map(field) : [])] : [])],
        x.outcome !== 'Granted' || (!!match && !resolved));
    } else if (kind === 'ActionPlanned') {
      const id = field(x.approval_ref), binding = requests.get(id);
      const bound = !!id && !!binding && !!field(x.plan_digest) && x.plan_digest === binding.plan_digest &&
        !!field(x.scope) && x.scope === binding.scope && grants.get(id) === 'Granted';
      const permission = bound && Array.isArray(binding?.requested_permissions) ? binding.requested_permissions.map(field) : [];
      if (field(x.remote_placement)) placements.set(intent, field(x.remote_placement));
      if (x.backend === 'Remote' && !id) {
        const k = key(x);
        const unique = k && intent && field(x.remote_placement) && plans.get(k) === 1 && asks.get(k) === 1 &&
          !Array.from(requests.values()).some(r => key(r) === k);
        if (unique) remote.set(k,{intent});
        push(unique ? '远端动作计划' : '授权待核实', [intent,field(x.scope),field(x.remote_placement)],!unique);
        continue;
      }
      push(id ? bound ? '审批与动作匹配' : '授权待核实' : '动作计划',
        [intent, field(x.backend), field(x.scope), id || '无单次审批引用', ...permission, field(x.remote_placement)], !!id && !bound);
    } else if (kind === 'ActionStarted') {
      push('动作开始', [intent, field(x.backend), placements.get(intent) ?? '', field(x.remote_lease)]);
    } else if (kind === 'ActionCompleted') {
      const previous = unknowns.get(intent);
      if (previous && field(x.remote_receipt)) {
        previous.label = '曾等待回执';
        previous.attention = false;
      }
      push('动作完成', [intent, field(x.result_ref), field(x.remote_receipt)]);
    } else if (kind === 'ActionOutcomeUnknown') {
      push('结果未知，停止重试', [intent, field(x.probe_hint), field(x.remote_lease)], true);
      if (intent && field(x.remote_lease)) unknowns.set(intent, facts[facts.length-1]);
    } else if (['ActionFailed','ActionDenied','ActionCancelled'].includes(kind)) {
      push(kind === 'ActionFailed' ? '动作失败' : kind === 'ActionDenied' ? '动作被拒绝' : '动作已取消',
        [intent, field(x.failure_ref), field(x.reason)], true);
    } else if (kind === 'VerificationFinished') {
      push('验收记录', [field(x.against), field(x.verifier_kind), field(x.outcome)]);
    } else if (kind === 'FailureEvidenceRecorded') {
      push('失败证据', [field(x.failure_ref), field(x.class)], true);
    }
  }
  return facts;
}

export type RemoteAttempt = { intent: string; lease: string };

export function remoteAttempt(events: BrainEvent[]): RemoteAttempt | null {
  let plan: Record<string, unknown> | null = null;
  let started: RemoteAttempt | null = null;
  let pending: RemoteAttempt | null = null;
  for (const { kind, payload } of events) {
    if (['ActionCompleted','ActionFailed','ActionCancelled','ActionDenied','RunComplete','RunFailed','RunAborted','RunLimited'].includes(kind)) return null;
    if (!['ActionPlanned','ActionStarted','ActionOutcomeUnknown'].includes(kind)) continue;
    const data = isRecord(payload) && payload[kind];
    if (!isRecord(data)) return null;
    const intent = field(data.intent_id), lease = field(data.remote_lease);
    if (kind === 'ActionPlanned') {
      if (plan || data.backend !== 'Remote' || !intent || !field(data.remote_placement) || !field(data.scope)) return null;
      plan = data;
    } else if (kind === 'ActionStarted') {
      if (!plan || started || data.backend !== 'Remote' || plan.intent_id !== intent || plan.scope !== data.scope || !lease) return null;
      started = { intent, lease };
    } else {
      if (!started || pending || started.intent !== intent || started.lease !== lease) return null;
      pending = started;
    }
  }
  return pending;
}

export async function readActivity(api: Pick<WorkbenchClient,'events'|'run'|'answer'>, entry: Activity, signal?: AbortSignal) {
  const { run: previous, row, plan } = entry;
  const current = await api.run(previous.run, signal);
  if (current.schema_version !== 1 || current.run !== previous.run || current.session !== row.item.session ||
      current.workspace !== row.item.workspace || current.source !== previous.source ||
      !Number.isSafeInteger(current.last_stream_seq) || current.last_stream_seq < previous.last_stream_seq) throw invalid();
  const stream = reduceEvents(emptyEvents(current.run), parseEvents(await api.events(current.run, 0, signal)));
  const accepted = stream.events.filter(e => e.kind === 'RunAccepted');
  const payload = accepted[0]?.payload;
  const receipt = isRecord(payload) && payload.RunAccepted;
  const bindings = stream.events.filter(e => e.kind === 'SessionBound');
  if (stream.gap || stream.watermark < current.last_stream_seq || accepted.length !== 1 ||
      !isRecord(receipt) || receipt.source !== current.source || receipt.session_ref !== current.session ||
      bindings.length > 1 || bindings.some(e => !isRecord(e.payload) || !isRecord(e.payload.SessionBound) ||
        e.payload.SessionBound.workspace !== current.workspace)) throw invalid();
  let answer: string | null = null;
  if (current.status === 'Complete' && !plan?.review) {
    const result = await api.answer(current.run, signal);
    if (result.schema_version !== 1 || result.run !== current.run ||
        (result.answer !== null && typeof result.answer !== 'string')) throw invalid();
    answer = result.answer;
  }
  const attempt = current.status === 'Waiting' && !plan?.review && bindings.length === 1 && stream.watermark === current.last_stream_seq
    ? remoteAttempt(stream.events) : null;
  return { answer, attempt, facts: actionLedger(stream.events), at: accepted[0].ts_unix_ms,
    watermark: stream.watermark, status: current.status };
}
