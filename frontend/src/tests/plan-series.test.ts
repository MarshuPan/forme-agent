import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendar, groupPlans, originalPlan, readSeries, slotId, type Series } from '../plan-series.ts';
import { cancelRemaining, mayCancel, rolePlans, submitPlan, type PlanCommand } from '../bot-plans.ts';
import type { Goal } from '../goal-workspaces.ts';
import type { ScheduledJob } from '../types.ts';

const v = { schema_version: 1 as const };
const role = { ...v, name: '编辑', duty: '整理' };
const goal: Goal = { ...v, id: 'weekly', workspace: 'home', revision: 2, name: '周报', goal: '复盘',
  workflow: '', bots: [role], projects: [] };
const start = (Math.floor(Date.now() / 60_000) + 120) * 60_000;
const series: Series = { ...calendar(start, 'Daily', 4)!, id: 'bot-plan:reviews' };
const plan: PlanCommand = { ...v, session: 's', command: series.id, revision: 2, kind: 'Review', at: start, note: '核对事实', series };
const envelope = { ...v, budget: 'units:0', scope: 'home', approval_rule: 'Deny', capability: { ...v, permissions: [], capabilities: [] } };
function job(command: PlanCommand, state = 'Pending'): ScheduledJob {
  const { at, series, revision, note, kind } = command;
  return { ...v, binding: { ...v, session: command.session, budget: 'units:0', envelope },
    intention: { ...v, id: command.command, trigger: { At: at }, expires_at: at + 3600000, state,
      seed: JSON.stringify({ ...v, revision, kind, series, note }) },
    run: null, run_status: null, lease_until: null, manual_review: false };
}
function slot(index: number, state = 'Pending', s = series) {
  return job({ ...plan, series: s, at: s.times[index], command: slotId(s,index) }, state);
}
const parse = (jobs: ScheduledJob[]) => rolePlans(jobs, 'home', new Set(['s']));
const noSession = async (): Promise<never> => { throw Error('unexpected new session'); };

test('local calendar skips weekends, tolerates month boundaries and keeps the selected hour', () => {
  const friday = new Date(2027, 0, 29, 9, 15).getTime();
  const weekdays = calendar(friday, 'Weekdays', 4)!;
  assert.deepEqual(weekdays.times.map((t) => new Date(t).getDay()), [5,1,2,3]);
  assert.equal(new Date(weekdays.times[1]).getMonth(), 1);
  assert.deepEqual(calendar(friday, 'Weekly', 12)!.times.map((t) => new Date(t).getHours()), Array(12).fill(9));
  assert.throws(() => calendar(new Date(2027, 0, 30, 9, 15).getTime(), 'Weekdays', 3));
  for (const n of [0,1,3.5,13]) assert.throws(() => calendar(friday, 'Daily', n));
  assert.equal(calendar(friday, 'Once', 0), undefined);
});

test('stored UTC offsets validate a 23-hour day independently of the viewing time zone', () => {
  const times = [Date.UTC(2027,2,13,14), Date.UTC(2027,2,14,13)];
  const s = { ...series, times, offsets: [-300,-240] };
  assert.deepEqual(readSeries(s, slotId(s,1), times[1]), s);
  assert.throws(() => readSeries({ ...s, offsets: [-300,-300] }, slotId(s,1), times[1]));
  assert.throws(() => readSeries(s, slotId(s,0), times[1]));
  assert.throws(() => readSeries({ ...s, offsets: [] }, slotId(s,1), times[1]));
});

test('a lost reply can be recovered after reload with the same session, skipping all accepted slots', async () => {
  const jobs: ScheduledJob[] = [];
  const writes: string[] = [];
  let created = 0;
  const api = {
    jobs: async () => jobs,
    createAssignment: async () => {
      created++;
      return { ...v, session: 's', workspace: 'home', title: '复盘', archived: false, created_at: 1, updated_at: 1 };
    },
    scheduleBot: async (entry: PlanCommand) => {
      assert.equal(entry.session, 's');
      writes.push(entry.command);
      jobs.push(job(entry));
      if (jobs.length === 2) throw Error('offline');
    },
  };
  await assert.rejects(submitPlan(api, goal, role, { ...plan, session: '' }), /offline/);
  jobs[0] = slot(0, 'Cancelled');
  const [partial] = groupPlans(parse(jobs));
  assert.equal(partial.length, 2);
  assert.deepEqual(await submitPlan(api, goal, role, originalPlan(partial[0])), { registered: 4, skipped: 0 });
  await submitPlan(api, goal, role, plan);
  assert.equal(created, 1);
  assert.deepEqual(writes, series.times.map((_, n) => slotId(series,n)));
  assert.equal(groupPlans(parse(jobs))[0][0].state, 'Cancelled');
});

test('conflicts are found before submitting any missing dates, even when a later slot differs', async () => {
  let writes = 0;
  const mismatch = job({ ...plan, command: slotId(series,2), at: series.times[2], note: 'changed' });
  const api = { jobs: async () => [mismatch], createAssignment: noSession, scheduleBot: async () => { writes++; } };
  await assert.rejects(submitPlan(api, goal, role, plan));
  assert.throws(() => parse([slot(1), mismatch]));
  await assert.rejects(submitPlan(api, { ...goal, revision: 3 }, role, plan));
  assert.equal(writes, 0);
});

test('repair skips elapsed slots and never reopens expired intentions', async () => {
  const older: Series = { ...calendar(start - 2 * 86400000, 'Daily', 4)!, id: series.id };
  const jobs = [slot(1, 'Expired', older)];
  const api = { jobs: async () => jobs, createAssignment: noSession, scheduleBot: async (item: PlanCommand) => { jobs.push(job(item)); } };
  assert.deepEqual(await submitPlan(api, goal, role, originalPlan(parse(jobs)[0])), { registered: 3, skipped: 1 });
  assert.deepEqual(groupPlans(parse(jobs))[0].map((r) => r.at), older.times.slice(1));
});

test('bulk cancel rechecks leases and pending status and leaves other sessions and groups untouched', async () => {
  const seen: string[] = [];
  const initial = parse([slot(0), slot(1), slot(2), slot(3)]).filter(mayCancel);
  const current = [slot(0, 'Done'), { ...slot(1), lease_until: start }, { ...slot(2), manual_review: true }, slot(3)];
  const api = { jobs: async () => current, cancelJob: async (id: string) => { seen.push(id); } };
  assert.equal(await cancelRemaining(api, 'home', initial), 1);
  assert.deepEqual(seen, [slotId(series,3)]);
  await assert.rejects(cancelRemaining(api, 'elsewhere', initial));
  await assert.rejects(cancelRemaining(api, 'home', [{ ...initial[0], session: 'elsewhere' }, initial[1]]));
  assert.equal(seen.length, 1);
});
