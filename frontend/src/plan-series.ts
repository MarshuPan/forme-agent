import { isRecord } from './types.ts';
import type { Plan, PlanCommand } from './bot-plans.ts';

export const cadenceLabels = { Once: '仅一次', Daily: '每天', Weekdays: '周一至周五', Weekly: '每周' };
export type Cadence = keyof typeof cadenceLabels;
export interface Series {
  schema_version: 1; id: string; cadence: Exclude<Cadence, 'Once'>; times: number[]; offsets: number[];
}
export type SeriesDates = Omit<Series, 'id'>;

export function calendar(start: number, cadence: Cadence, count: number): SeriesDates | undefined {
  if (cadence === 'Once') return;
  if (!Number.isInteger(count) || count < 2 || count > 12) throw new Error('重复次数为 2 至 12 次。');
  if (!Number.isSafeInteger(start) || start % 60000 !== 0) throw new Error('请选择有效的首次时间。');
  const day = new Date(start);
  const hour = day.getHours(), minute = day.getMinutes();
  const times: number[] = [], offsets: number[] = [];
  while (times.length < count) {
    if (!Number.isFinite(day.getTime()) || day.getHours() !== hour || day.getMinutes() !== minute)
      throw new Error('部分日期没有对应的本地时刻，请调整执行时间。');
    if (cadence === 'Weekdays' && (day.getDay() === 0 || day.getDay() === 6))
      throw new Error('首次时间请选择周一至周五。');
    times.push(day.getTime());
    offsets.push(-day.getTimezoneOffset());
    if (times.length === count) break;
    const days = cadence === 'Weekly' ? 7 : cadence === 'Weekdays' && day.getDay() === 5 ? 3 : 1;
    day.setDate(day.getDate() + days);
  }
  return { schema_version: 1, cadence, times, offsets };
}

export function slotId(series: Series, index: number) {
  return series.id + '-' + (index + 1);
}

// Validate against the saved offsets, even when reading from another time zone.
export function readSeries(value: unknown, id: string, at: number): Series | undefined {
  if (value === undefined) return;
  const invalid = new Error('计划时间表与执行记录不一致。');
  if (!isRecord(value) || value.schema_version !== 1 || typeof value.id !== 'string' ||
      !/^bot-plan:[a-zA-Z0-9-]{1,77}$/.test(value.id) ||
      !['Daily', 'Weekdays', 'Weekly'].includes(String(value.cadence)) ||
      !Array.isArray(value.times) || !Array.isArray(value.offsets) || value.times.length < 2 ||
      value.times.length > 12 || value.times.length !== value.offsets.length) throw invalid;
  const series: Series = { schema_version: 1, id: value.id, cadence: value.cadence as Series['cadence'],
    times: value.times, offsets: value.offsets };
  let previous = 0;
  series.times.forEach((time, index) => {
    const offset = series.offsets[index];
    if (!Number.isSafeInteger(time) || time <= 0 || time > 8.64e15 || time % 60000 ||
        !Number.isInteger(offset) || offset < -720 || offset > 840) throw invalid;
    const local = time + offset * 60000;
    const weekday = new Date(local).getUTCDay();
    if (!Number.isFinite(weekday) || (series.cadence === 'Weekdays' && (weekday === 0 || weekday === 6))) throw invalid;
    const days = series.cadence === 'Weekly' ? 7 : series.cadence === 'Weekdays' && weekday === 1 ? 3 : 1;
    if (index && (local - previous !== days * 86400000 || Math.abs(offset - series.offsets[index - 1]) > 120)) throw invalid;
    previous = local;
  });
  const index = series.times.indexOf(at);
  if (index < 0 || slotId(series, index) !== id) throw invalid;
  return series;
}

export function sameSeries(a?: Series, b?: Series) {
  if (!a || !b) return a === b;
  return a.id === b.id && a.cadence === b.cadence && a.times.length === b.times.length &&
    a.times.every((time, n) => time === b.times[n] && a.offsets[n] === b.offsets[n]);
}

export function samePlan(plan: Plan, draft: PlanCommand) {
  return plan.revision === draft.revision && plan.session === draft.session && plan.note === draft.note &&
    plan.kind === draft.kind && sameSeries(plan.series, draft.series);
}

export function originalPlan(p: Plan): PlanCommand {
  return { schema_version: 1, command: p.series?.id ?? p.id, session: p.session, at: p.series?.times[0] ?? p.at,
    note: p.note, kind: p.kind, revision: p.revision, series: p.series };
}

export function groupPlans(plans: Plan[]) {
  const groups = new Map<string, Plan[]>();
  for (const plan of plans) {
    const key = JSON.stringify([plan.session, plan.series?.id ?? plan.id, !!plan.series]);
    const group = groups.get(key);
    if (!group) groups.set(key, [plan]);
    else if (!samePlan(plan, originalPlan(group[0]))) throw new Error('同一计划的登记内容不一致。');
    else group.push(plan);
  }
  return [...groups.values()].map((items) => items.sort((a,b) => a.at - b.at));
}
