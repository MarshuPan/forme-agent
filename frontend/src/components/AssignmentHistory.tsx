import { useEffect, useState } from 'react';
import { Archive, ArrowUpRight, Bot, CircleAlert, History, MessageSquare, RefreshCw, Timer } from 'lucide-react';
import { assignmentViews, type Assignment, type AssignmentView } from '../assignments.ts';
import type { WorkbenchClient } from '../api/client.ts';
import type { RunSummary, WorkbenchSessionRecord } from '../types.ts';
import type { Goal } from '../goal-workspaces.ts';
import { belongsToBot } from '../bot-capabilities.ts';

export function useAssignmentHistory(api: WorkbenchClient, owner: string | null, sessions: WorkbenchSessionRecord[],
  runs: RunSummary[], active: boolean, refreshRuns: () => Promise<void>, refreshSessions: () => Promise<void>) {
  const [directory, setDirectory] = useState<{ owner: string; items: Assignment[] } | null>(null);
  const [issue, setIssue] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!owner) { setDirectory(null); setIssue(''); return; }
    let cancelled = false;
    void api.assignments().then((items) => {
      if (!cancelled) { setDirectory({ owner, items }); setIssue(''); }
    }).catch((problem) => {
      if (!cancelled) { setDirectory(null); setIssue(problem.message); }
    });
    return () => { cancelled = true; };
  }, [api, owner, sessions, revision, active]);
  const items = directory?.owner === owner ? directory.items : [];
  const views = assignmentViews(items, sessions, runs);
  const hasUnfinished = views.some((row) => row.active || row.waiting || (row.item.submitted && !row.run));
  useEffect(() => {
    if (!active || !hasUnfinished) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden) {
        try { await refreshRuns(); }
        catch { if (alive) setIssue('运行状态暂不可读。'); return; }
      }
      if (alive) timer = setTimeout(poll, 8000);
    };
    timer = setTimeout(poll, 8000);
    return () => { alive = false; clearTimeout(timer); };
  }, [active, hasUnfinished, refreshRuns]);
  async function reload() {
    if (busy) return;
    setBusy(true);
    try { await Promise.all([refreshRuns(), refreshSessions()]); setRevision((v) => v + 1); }
    catch { setIssue('交办记录刷新失败，请重试。'); }
    finally { setBusy(false); }
  }
  return { views, issue, reload, busy, loading: !directory && !issue };
}

export type HistoryProps = {
  history: ReturnType<typeof useAssignmentHistory>;
  resume: (row: AssignmentView) => void;
  selected: string | null;
};

export function AssignmentHistory({ history, selected, resume, goal, locked, role }: HistoryProps & {
  goal: Goal; locked: boolean; role?: Goal['bots'][number];
}) {
  const [bot, setBot] = useState('');
  const [project, setProject] = useState('');
  const [status, setStatus] = useState('');
  const [limit, setLimit] = useState(8);
  const rows = history.views.filter((row) => role ? belongsToBot(row, goal, role) :
    row.item.target.id === goal.id && row.item.workspace === goal.workspace);
  const roles = [...new Set(rows.flatMap(({ item }) => item.target.bot ? [item.target.bot] : []))];
  const projects = [...new Set(rows.flatMap(({ item }) => item.target.project ? [item.target.project] : []))];
  const visible = rows.filter((row) => (!bot || row.item.target.bot === bot) && (!project || row.item.target.project === project) &&
    (!status || (status === 'active' ? row.active : status === 'waiting' ? row.waiting : row.session.archived)));
  return <section className="assignment-history">
    <div className="goal-bar"><h2><History />交办记录 <small>{rows.length}</small></h2>
      <button className="tool" title="刷新交办记录" aria-label="刷新交办记录" disabled={history.busy} onClick={() => void history.reload()}><RefreshCw /></button>
    </div>
    {history.issue ? <p className="form-error" role="alert">{history.issue}</p> : history.loading ? <p role="status">正在读取交办…</p> : <>
      {rows.length > 0 && <div className="history-filters">
        {!role && <select aria-label="筛选 Bot" value={bot} onChange={(e) => setBot(e.target.value)}><option value="">全部 Bot</option>
          {roles.map((name) => <option key={name}>{name}</option>)}</select>}
        <select aria-label="筛选项目" value={project} onChange={(e) => setProject(e.target.value)}><option value="">全部项目</option>
          {projects.map((ref) => <option key={ref}>{ref}</option>)}</select>
        <select aria-label="筛选状态" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">全部状态</option>
          <option value="active">进行中</option><option value="waiting">待处理</option><option value="archived">已归档</option></select>
      </div>}
      {visible.length === 0 && <p className="history-empty">{rows.length ? '没有符合条件的交办' : '暂无交办'}</p>}
      {visible.slice(0,limit).map((row) => {
        const target = row.item.target;
        const Icon = row.session.archived ? Archive : row.waiting ? CircleAlert : row.active ? Timer : target.bot ? Bot : MessageSquare;
        const label = [target.bot || '主脑', target.project, '版本 ' + target.revision, row.session.archived && '已归档'].filter(Boolean).join(' · ');
        return <button className="activity-row" disabled={locked} key={row.session.session} onClick={() => resume(row)}
          aria-pressed={row.session.session === selected} title={row.session.title}>
          <Icon /><span><strong>{row.session.title}</strong><small>{label}</small></span>
          <span className={row.waiting ? 'needs-attention' : ''}>{row.state}</span><ArrowUpRight />
        </button>;
      })}
      {visible.length > limit && <button className="text-button" onClick={() => setLimit(limit + 8)}>查看更多</button>}
    </>}
  </section>;
}
