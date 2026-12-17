import { useEffect, useState } from 'react';
import { ArrowUpRight, BookmarkPlus, CalendarClock, Check, ChevronDown, FileSearch, FileText, FolderOpen, RefreshCw, Upload, X } from 'lucide-react';
import { prepareExcerpt, type Excerpt } from '../report-excerpt.ts';
import { newKey, type WorkbenchClient } from '../api/client.ts';
import { belongsToBot } from '../bot-capabilities.ts';
import { botActivity, readActivity, runLabels, scopedItems, type Activity } from '../bot-records.ts';
import { planType } from '../bot-plans.ts';
import type { Goal, Role } from '../goal-workspaces.ts';
import type { AssignmentView } from '../assignments.ts';
import { stateLabels, type WorkbenchItem } from '../workbench.ts';
import type { HistoryProps } from './AssignmentHistory.tsx';
import { CandidateControl } from './BrainViews.tsx';
import { MemoryMaterial } from './MemoryMaterial.tsx';
import { SessionArtifacts } from './SessionArtifacts.tsx';

type Props = { api: WorkbenchClient; files: boolean; activity: HistoryProps; locked: boolean; goal: Goal; role: Role };
type Reader = { api: WorkbenchClient; entries: Activity[] };
type Mode = '文件' | '记忆候选' | '原始记忆' | '全部活动' | '定时报告' | '待核实';
const time = (at?: number) => at ? new Date(at).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }) : '';

export function BotRecords({ api, files, activity, locked, goal, role }: Props) {
  const { history } = activity;
  const [mode, setMode] = useState<Mode>(files ? '文件' : '全部活动');
  const [selection, select] = useState('');
  const [revision, refresh] = useState(0);
  const [entries, setEntries] = useState<Activity[] | null>(null);
  const [error, warn] = useState('');
  const options: Mode[] = files ? ['文件','记忆候选','原始记忆'] : ['全部活动','定时报告','待核实'];
  const rows = history.views.filter(row => belongsToBot(row, goal, role));
  const selected = rows.find(row => row.item.session === selection) ?? rows[0];
  const signature = JSON.stringify(rows.map(row => [row.item, row.session]));
  const needsRuns = mode !== '文件';
  useEffect(() => {
    let active = true;
    setEntries(null); warn('');
    if (!needsRuns || !rows.length) return;
    void Promise.all([api.runs(), api.jobs()]).then(([runs,jobs]) => {
      if (active) setEntries(botActivity(goal, role, rows, runs, jobs).reverse());
    }).catch(problem => { if (active) warn(problem.message); });
    return () => { active = false; };
  }, [api, signature, revision, needsRuns, goal, role]);
  const visible = entries?.filter(entry => mode === '定时报告' ? entry.plan :
    mode !== '待核实' || entry.plan?.review || ['Waiting','Failed','Limited','Aborted'].includes(entry.run.status));
  return <div className="bot-records">
    <div className="goal-bar">
      <div className="catalog-filter">{options.map(value => <button key={value} aria-pressed={value === mode}
        onClick={() => setMode(value)}>{value}</button>)}</div>
      <button className="tool" title="刷新记录" aria-label="刷新记录" disabled={history.busy}
        onClick={async () => { await history.reload(); refresh(n => n + 1); }}><RefreshCw /></button>
    </div>
    {history.issue || error ? <p className="form-error" role="alert">{history.issue || error}</p> :
      history.loading ? <p role="status">读取交办中…</p> : !selected ? <p>暂无交办</p> :
      mode === '文件' ? <>
        <label className="goal-bar file-select"><FolderOpen size={17} />交办
          <select value={selected.item.session} onChange={e => select(e.target.value)}>
            {rows.map(({item, session}) => <option key={item.session} value={item.session}>{session.title} · {item.target.project ?? '独立交办'}</option>)}
          </select>
        </label>
        <Attachments key={selected.item.session} row={selected} api={api} locked={locked || !!role.controls?.paused} />
      </> : !entries || !visible ? <p role="status">核对运行记录…</p> : files ?
        <MemoryList key={mode} api={api} entries={entries} workspace={goal.workspace} section={mode === '原始记忆' ? 'Memory' : 'Cognition'} /> :
        !visible.length ? <p>暂无相关活动</p> :
        visible.map(entry => <RunRow key={entry.run.run} api={api} entry={entry} locked={locked} resume={activity.resume} />)}
  </div>;
}

function Attachments({ api, row, locked }: { api: WorkbenchClient; row: AssignmentView; locked: boolean }) {
  const [pending, hold] = useState<{ key: string; file: File } | null>(null);
  const [revision, refresh] = useState(0);
  const [busy, block] = useState(false);
  const [error, warn] = useState('');
  const disabled = locked || busy || row.session.archived;
  async function upload(item: NonNullable<typeof pending>) {
    if (disabled) return;
    warn('');
    if (!item.file.size || item.file.size > 4 * 1024 * 1024) { warn('文件须大于 0 且最多 4 MiB。'); return; }
    block(true); hold(item);
    try {
      const saved = await api.uploadArtifact(row.item.session, row.item.workspace, item.file, item.key);
      if (saved.schema_version !== 1 || saved.scope !== 'workbench-artifact:' + row.item.session ||
          saved.bytes !== item.file.size || !saved.content_ref) throw new Error('附件回执不匹配。');
      hold(null); refresh(n => n + 1);
    } catch (e) { warn((e as Error).message); }
    finally { block(false); }
  }
  return <>
    <div className="goal-bar">
      <small>{row.session.archived ? '已归档' : row.item.workspace}</small>
      {pending ? <button className="secondary-button" disabled={disabled} onClick={() => void upload(pending)}>
        <RefreshCw />{busy ? '上传中' : '核实原上传'}</button> :
        <label className="text-button file-add"><Upload size={16} />添加文件
          <input type="file" aria-label="添加文件" disabled={disabled} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = '';
            if (file) void upload({ key: newKey('artifact'), file });
          }} />
        </label>}
    </div>
    {error && <p role="alert" className="form-error">{error}</p>}
    <SessionArtifacts api={api} session={row.item.session} revision={revision} showEmpty />
  </>;
}

function MemoryList({ api, entries, workspace, section }: Reader & { workspace: string; section: 'Cognition' | 'Memory' }) {
  const [items, setItems] = useState<WorkbenchItem[]>([]);
  const [digest, setDigest] = useState<string | null>(null);
  const [more, next] = useState<number | null>(null);
  const [offset, read] = useState(0);
  const [error, warn] = useState('');
  const [busy, block] = useState(true);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    const expected = offset ? digest : null;
    block(true); warn('');
    void api.workbench(section, offset, expected, workspace).then(page => {
      if (!active) return;
      const selected = scopedItems(page, entries, workspace, section, offset, expected);
      setItems(previous => offset ? [...previous, ...selected] : selected);
      setDigest(page.digest); next(page.next_offset);
    }).catch(problem => {
      if (active) { warn(problem.message); setItems([]); next(null); }
    }).finally(() => { if (active) block(false); });
    return () => { active = false; };
  }, [api, workspace, section, offset, revision, entries]);
  return <>
    {error && <p className="form-error" role="alert">{error}</p>}
    {items.map(item => <article key={JSON.stringify([item.run,item.event,item.id,digest])} className="memory-entry">
      <div className="goal-bar"><strong>{stateLabels[item.state] ?? item.state}</strong><small>{time(item.at)}</small></div>
      <p>{item.summary}</p>
      {item.origin_run && item.state === 'Candidate' && <small>报告摘录 · 仍为候选，尚无独立验证</small>}
      <details><summary>来源与证据 · {item.evidence_count}</summary>
        <p>{entries.find(entry => entry.run.run === (item.origin_run ?? item.run))?.row.session.title}</p>
        {item.origin_run && <p>来源运行 {item.origin_run}</p>}
        <small>{item.run} · #{item.stream_seq} · {item.event}</small>
        {item.evidence.map(ref => <p key={ref}>{ref}</p>)}
        {!!item.derived_count && <small>关联对象 {item.derived_count} · {item.derived.join(' · ')}</small>}
      </details>
      {item.kind === 'Memory' && digest && <MemoryMaterial api={api} item={item} snapshot={digest} scope={workspace} />}
      {!!item.reviews.length && <CandidateControl api={api} item={item} changed={() => {
        setItems([]); read(0); refresh(n => n + 1);
      }} />}
    </article>)}
    {busy ? <p role="status">读取记忆…</p> : !items.length && !error && <p>{more === null ? '没有可归属到该角色的记录' : '当前页没有该角色的记录'}</p>}
    {more !== null && <button disabled={busy} className="secondary-button" onClick={() => read(more)}>继续查找</button>}
  </>;
}

function RunRow({ entry, api, locked, resume }: Pick<Reader,'api'> & { entry: Activity; locked: boolean; resume: HistoryProps['resume'] }) {
  const [open, expand] = useState(false);
  const [data, setData] = useState<Awaited<ReturnType<typeof readActivity>> | null>(null);
  const [checking, setChecking] = useState(false);
  const [notice, tell] = useState('');
  const [error, warn] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    warn(''); setData(null); tell('');
    void readActivity(api, entry, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result);
    }).catch(problem => { if (!controller.signal.aborted) warn(problem.message); });
    return () => controller.abort();
  }, [api, open, entry]);
  const { run, row, plan } = entry;
  async function checkReceipt() {
    if (!data?.attempt || checking || locked) return;
    setChecking(true); tell('');
    try {
      const seq = await api.checkRemote({ ...run, last_stream_seq: data.watermark }, data.attempt);
      const current = await readActivity(api, entry);
      if (current.watermark < seq) throw new Error('未读到最新记录');
      setData(current);
      tell(current.attempt ? '结果仍待核实，未重复执行。' : '已刷新原运行记录。');
    } catch {
      tell('未能核实原回执，未重复执行。');
    } finally { setChecking(false); }
  }
  const Icon = plan ? CalendarClock : FileText;
  return <article className="record-entry">
    <button className="activity-row" disabled={checking} aria-expanded={open} onClick={() => expand(!open)}>
      <Icon /><span><strong>{plan?.note || row.session.title}</strong>
        <small>{plan ? planType[plan.kind] : '对话'} · {row.item.target.project ?? '独立交办'} · {time(data?.at ?? plan?.at) || run.run}</small></span>
      <span>{plan?.review ? '需核实' : runLabels[data?.status ?? run.status]}</span><ChevronDown />
    </button>
    {open && <div className="activity-detail">
      {error ? <p role="alert" className="form-error">{error}</p> : !data ? <p role="status">核实中…</p> : <>
        <small>{run.run} · 已核对 {data.watermark} 条事件</small>
        {!!data.answer && <p className="plan-answer">{data.answer}</p>}
        {!!data.answer && !plan?.review && data.status === 'Complete' &&
          <ExcerptEditor api={api} entry={entry} answer={data.answer} locked={locked} />}
        <ol className="fact-list">{data.facts.map(fact => <li key={fact.seq}>
          <small>#{fact.seq}</small><strong className={fact.attention ? 'needs-attention' : ''}>{fact.label}</strong><span>{fact.detail}</span>
        </li>)}</ol>
        {data.attempt && <button className="secondary-button" disabled={locked || checking}
          onClick={() => void checkReceipt()}><FileSearch />{checking ? '核实中…' : '核实原回执'}</button>}
        {notice && <p role="status">{notice}</p>}
      </>}
      <button className="text-button" disabled={locked} onClick={() => resume(row)}>原交办<ArrowUpRight /></button>
    </div>}
  </article>;
}

function ExcerptEditor({api, entry, answer, locked}: Pick<Reader,'api'> & {entry: Activity; answer: string; locked: boolean}) {
  const [text, edit] = useState<string | null>(null);
  const [pending, hold] = useState<Excerpt | null>(null);
  const [busy, block] = useState(false);
  const [issue, warn] = useState('');
  const [saved, confirm] = useState('');
  const bytes = new TextEncoder().encode(text ?? '').length;
  const valid = !!text?.trim() && bytes <= 1200 && answer.includes(text);
  async function submit() {
    if (!text || !valid || locked || busy) return;
    block(true); warn('');
    try {
      const command = pending ?? await prepareExcerpt({...entry.run,status:'Complete'},answer,text);
      hold(command);
      confirm(await api.submitExcerpt(command));
      hold(null); edit(null);
    } catch(err) { warn((err as Error).message); }
    finally { block(false); }
  }
  return text === null ? <div className="goal-bar">
    <button className="text-button" disabled={locked} onClick={() => {
      const selection = window.getSelection()?.toString();
      edit(selection && answer.includes(selection) ? selection : answer); confirm(''); warn('');
    }}><BookmarkPlus size={16}/>摘录为候选</button>
    {saved && <small role="status" title={saved}>已提交 · 资料与记忆 / 记忆候选</small>}
  </div> : <div className="excerpt-editor">
    <textarea rows={4} aria-label="报告原文摘录" value={text} disabled={busy || !!pending} onChange={e=>edit(e.target.value)}/>
    <div className="goal-bar">
      <small>{text && !answer.includes(text) ? '与原文不符' : bytes + ' / 1,200 字节'}</small>
      <button className="secondary-button" disabled={locked || busy || !valid} onClick={() => void submit()}>
        {pending ? <RefreshCw/> : <Check/>}{busy ? '提交中' : pending ? '核实原提交' : '提交候选'}</button>
      <button className="tool" aria-label="关闭摘录" title="关闭摘录" disabled={busy} onClick={() => {edit(null);hold(null);warn('');}}><X/></button>
    </div>
    {issue && <p className="form-error" role="alert">{issue}</p>}
  </div>;
}
