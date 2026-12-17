import { useEffect, useState, type FormEvent } from 'react';
import { CalendarClock, CalendarPlus, ChevronDown, Clock, FileText, RefreshCw, Repeat2, X } from 'lucide-react';
import { ApiError, newKey, type WorkbenchClient } from '../api/client.ts';
import { belongsToBot } from '../bot-capabilities.ts';
import { cancelRemaining, localTime, mayCancel, planState, planType, readReport, rolePlans, submitPlan, type Plan, type PlanCommand, type PlanKind } from '../bot-plans.ts';
import { cadenceLabels, calendar, groupPlans, originalPlan, type Cadence, type SeriesDates } from '../plan-series.ts';
import type { Goal, Role } from '../goal-workspaces.ts';
import type { HistoryProps } from './AssignmentHistory.tsx';

type Props = {
  api: WorkbenchClient; goal: Goal; role: Role; activity: HistoryProps; active: boolean; locked: boolean;
};
const next = () => localTime(Date.now() + 3600000);
const display = (ms: number) => new Date(ms).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export function BotPlans({ api, goal, role, activity, active, locked }: Props) {
  const [at, time] = useState(next);
  const [kind, choose] = useState<PlanKind>('Review');
  const [cadence, repeat] = useState<Cadence>('Once');
  const [count, setCount] = useState('5');
  const [note, edit] = useState('');
  const [session, select] = useState('');
  const [pending, remember] = useState<PlanCommand | null>(null);
  const [working, block] = useState(false);
  const [issue, warn] = useState('');
  const [readError, fail] = useState(false);
  const [plans, show] = useState<Plan[] | null>(null);
  const [revision, refresh] = useState(0);
  const [notice, notify] = useState('');
  const history = activity.history;
  const rows = history.views.filter((row) => belongsToBot(row, goal, role));
  const ids = JSON.stringify(rows.map((row) => row.item.session).sort());
  const paused = role.controls?.paused;
  let dates: SeriesDates | undefined, calendarError = '';
  const start = new Date(at).getTime();
  try {
    if (!Number.isSafeInteger(start) || localTime(start) !== at) throw new Error('请选择有效的本地时间。');
    dates = calendar(start, cadence, Number(count));
  } catch (problem) { calendarError = (problem as Error).message; }
  const reload = () => refresh((v) => v + 1);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    show(null); fail(false);
    async function read() {
      try {
        const all = rolePlans(await api.jobs(), goal.workspace, new Set(JSON.parse(ids) as string[]));
        if (!alive) return;
        show(all);
        if (all.some((p) => !p.review && (p.state === 'Pending' || p.state === 'Fired' || ['Accepted','Running'].includes(p.status ?? ''))))
          timer = setTimeout(() => void read(), 15000);
      } catch { if (alive) { fail(true); show(null); } }
    }
    void read();
    return () => { alive = false; clearTimeout(timer); };
  }, [api, active, ids, goal.workspace, revision]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (working || locked || paused) return;
    const input = note.trim();
    if (!pending && (!input || new TextEncoder().encode(input).length > 1800 || /\p{Cc}/u.test(input.replaceAll('\n','')))) {
      warn('请填写关注内容，最多 1800 字节。'); return;
    }
    if (!pending && (calendarError || start <= Date.now())) {
      warn('请选择有效的未来时间。'); return;
    }
    const command = pending?.command ?? newKey('bot-plan');
    const original: PlanCommand = pending ?? { schema_version: 1, command, revision: goal.revision, kind, session, at: start, note: input,
      series: dates ? { ...dates, id: command } : undefined };
    block(true); warn(''); notify(''); remember(original);
    try {
      const result = await submitPlan(api, goal, role, original);
      remember(null); edit(''); time(next()); repeat('Once');
      notify(result.skipped ? `已登记 ${result.registered} 次 · 已错过 ${result.skipped} 次`
        : original.series ? `已登记 ${result.registered} 次 · 首次 ${display(original.at)}` : '已安排 · ' + display(original.at));
    } catch (error) {
      if (error instanceof ApiError && [400,403,409,422].includes(error.status)) remember(null);
      warn((error as Error).message);
    } finally { await history.reload(); reload(); block(false); }
  }
  async function changeSeries(group: Plan[], action: 'repair' | 'cancel') {
    if (working || pending) return;
    block(true); warn(''); notify('');
    try {
      if (action === 'cancel') {
        const stopped = await cancelRemaining(api, goal.workspace, group);
        notify('已取消 ' + stopped + ' 次');
      } else {
        const result = await submitPlan(api, goal, role, originalPlan(group[0]));
        notify(`已登记 ${result.registered} 次 · 已错过 ${result.skipped} 次`);
      }
    } catch (problem) { warn((problem as Error).message + ' 请核对已登记的日期。'); }
    finally { reload(); block(false); }
  }
  const unavailable = history.loading || history.issue || readError || !plans;
  return <div className="bot-plans" hidden={!active}>
    {paused && <p className="notice">已暂停新计划 · 已安排的计划仍有效</p>}
    {locked && !paused && <small>请先保存档案修改或核实上一项操作</small>}
    <form className="goal-editor" onSubmit={save}>
      <fieldset disabled={Boolean(working || pending || locked || paused || unavailable)}>
        <div className="goal-pair">
          <label>计划类型<select value={kind} onChange={(e) => choose(e.target.value as PlanKind)}>
            <option value="Review">定时复盘</option><option value="Memory">记忆整理</option></select></label>
          <label>执行时间<input required type="datetime-local" value={at} onChange={(e) => time(e.target.value)} /></label>
        </div>
        <div className="plan-repeat">
          <label>重复<select value={cadence} onChange={(e) => repeat(e.target.value as Cadence)}>
            {Object.entries(cadenceLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          {cadence !== 'Once' && <label>总次数<input type="number" min={2} max={12} required value={count}
            onChange={(e) => setCount(e.target.value)} /></label>}
        </div>
        {calendarError && <span role="alert" className="form-error">{calendarError}</span>}
        {dates && <details className="series-preview">
          <summary>{dates.times.length} 次 · 最后一次 {display(dates.times.at(-1)!)}</summary>
          <ol>{dates.times.map((t) => <li key={t}>{display(t)}</li>)}</ol>
        </details>}
        <label>关联交办<select value={session} onChange={(e) => select(e.target.value)}>
          <option value="">独立交办</option>{rows.filter((r) => !r.session.archived).map((r) =>
            <option key={r.item.session} value={r.item.session}>{r.session.title} · {r.item.target.project ?? '无项目'}</option>)}</select></label>
        <label>关注内容<textarea required rows={3} value={note} onChange={(e) => edit(e.target.value)}
          placeholder={kind === 'Review' ? '本次要检查的进展、风险和决策' : '待归纳的偏好、约定或经验'} /></label>
      </fieldset>
      <div className="goal-bar plan-submit">
        <small><Clock size={14} />{Intl.DateTimeFormat().resolvedOptions().timeZone} · 每次有效期 1 小时 · 仅分析</small>
        <button className="primary-button" disabled={working || locked || paused || (!pending && Boolean(unavailable || !note.trim() || calendarError))}>
          <CalendarPlus />{working ? '核实中…' : pending ? '核实原计划' : dates ? '安排 ' + dates.times.length + ' 次' : '安排计划'}</button>
      </div>
    </form>
    {issue && <p className="form-error" role="alert">{issue}</p>}
    {notice && <p role="status">{notice}</p>}
    <section><div className="goal-bar"><h2><CalendarClock />计划记录</h2>
      <button className="tool" title="刷新计划" aria-label="刷新计划" disabled={working || history.busy}
        onClick={async () => { await history.reload(); reload(); }}><RefreshCw /></button></div>
      {history.issue || readError ? <p role="alert">未能读取计划，请检查主脑调度服务。</p> :
        history.loading || !plans ? <p role="status">正在读取计划…</p> : plans.length === 0 ? <p className="history-empty">暂无计划</p> :
        groupPlans(plans).map((group) => {
          const first = group[0];
          const session = rows.find((r) => r.item.session === first.session)?.session;
          const common = { api, workspace: goal.workspace, reload, disabled: working || !!pending };
          return first.series ? <PlanSeries key={first.series.id + first.session} group={group} title={session?.title}
            repairable={!locked && !paused && !!session && !session.archived && first.revision === goal.revision}
            change={changeSeries} {...common} /> : <PlanRow key={first.id} plan={first} title={session?.title} {...common} />;
        })}
    </section>
  </div>;
}

type RowProps = { api: WorkbenchClient; workspace: string; reload: () => void; title?: string; disabled: boolean };
function PlanSeries({ group, repairable, change, ...props }: RowProps & {
  group: Plan[]; repairable: boolean; change: (items: Plan[], action: 'cancel' | 'repair') => Promise<void>;
}) {
  const [confirm, ask] = useState<Plan[] | null>(null);
  const first = group[0], series = first.series!;
  const remaining = group.filter(mayCancel);
  const reports = group.filter((p) => p.status === 'Complete' && p.run && !p.review).length;
  const entries = series.times.map((t) => group.find((p) => p.at === t));
  const missing = series.times.filter((t, i) => !entries[i] && t > Date.now());
  const nextSlot = remaining[0];
  const attention = group.filter((p) => p.review || ['Failed', 'Limited', 'Waiting', 'Aborted'].includes(p.status ?? '')).length;
  return <details className="plan-series">
    <summary>
      <span className="goal-bar"><strong><Repeat2 size={16} />{cadenceLabels[series.cadence]} · {planType[first.kind]}</strong>
        <small>已登记 {group.length}/{series.times.length} · {reports} 份报告</small><ChevronDown size={16} /></span>
      <span className="series-note">{first.note}</span>
      <small>{nextSlot && '下次 ' + display(nextSlot.at)}
        {attention > 0 && <span>待核实 {attention} 次</span>}
        {group.length !== entries.length && <span>未登记 {entries.length - group.length} 次</span>}
        {!nextSlot && group.length === entries.length && '无待触发安排'}</small>
    </summary>
    <div className="series-toolbar goal-bar">
      <small>{props.title}</small>
      {confirm ? <div className="goal-actions">
        <button className="secondary-button" disabled={props.disabled}
          onClick={() => { void change(confirm, 'cancel'); ask(null); }}>确认取消 {confirm.length} 次</button>
        <button className="text-button" onClick={() => ask(null)}>保留</button>
      </div> : <div className="goal-actions">
        {missing.length > 0 && repairable && <button className="secondary-button" disabled={props.disabled}
          onClick={() => void change(group, 'repair')}><CalendarPlus />补齐 {missing.length} 次</button>}
        {remaining.length > 0 && <button className="text-button" disabled={props.disabled}
          onClick={() => ask(remaining)}><X />取消剩余计划</button>}
      </div>}
    </div>
    {entries.map((plan,index) => plan ?
      <PlanRow key={plan.id} plan={plan} {...props} title={undefined} disabled={props.disabled || !!confirm} /> :
      <div className="plan-row goal-bar" key={series.times[index]}><strong>第 {index + 1} 次</strong>
        <small>{display(series.times[index])}</small><span>{series.times[index] > Date.now() ? '未登记' : '未登记 · 已错过'}</span></div>)}
  </details>;
}

function PlanRow({ plan, api, workspace, reload, title, disabled }: RowProps & { plan: Plan }) {
  const [busy, block] = useState(false);
  const [error, warn] = useState('');
  const [answer, show] = useState('');
  const [confirm, ask] = useState(false);
  async function perform(cancel: boolean) {
    if (busy) return;
    block(true); warn('');
    try {
      if (cancel) { await api.cancelJob(plan.id, 'cancel-' + plan.id); reload(); }
      else show(await readReport(api, workspace, plan));
    } catch (problem) { warn((problem as Error).message); }
    finally { block(false); ask(false); }
  }
  return <article className="plan-row">
    <div className="goal-bar"><strong>{plan.series ? '第 ' + (plan.series.times.indexOf(plan.at)+1) + ' 次' : planType[plan.kind]}</strong>
      <small>{display(plan.at)}</small><span>{planState(plan)}</span></div>
    {!plan.series && <p>{plan.note}</p>}
    {(title || mayCancel(plan) || plan.status === 'Complete') && <div className="goal-bar"><small>{title}</small>
      {mayCancel(plan) && !disabled && (confirm ? <div className="goal-actions">
        <button className="secondary-button" disabled={busy} onClick={() => void perform(true)}>确认取消</button>
        <button className="text-button" disabled={busy} onClick={() => ask(false)}>保留</button></div> :
        <button className="text-button" onClick={() => ask(true)}><X />{plan.series ? '取消本次' : '取消计划'}</button>)}
      {plan.status === 'Complete' && !plan.review && <button className="secondary-button" disabled={busy} aria-expanded={!!answer}
        onClick={() => answer ? show('') : void perform(false)}>{answer ? <ChevronDown /> : <FileText />}{answer ? '收起报告' : '查看报告'}</button>}
    </div>}
    {answer && <p className="plan-answer">{answer}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </article>;
}
