import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Bot, ChevronRight, Folder, Layers3, MessageSquare, Pencil, Plus, RefreshCw, Settings2, Workflow } from 'lucide-react';
import type { WorkbenchClient } from '../api/client.ts';
import { delegate, newGoal, projectInScope, readGoalData, type Goal, type GoalData, type GoalDraft, type Role } from '../goal-workspaces.ts';
import { WorkspaceView } from './Workspace.tsx';
import { GoalEditor } from './GoalEditor.tsx';
import { BotProfile } from './BotProfile.tsx';
import { ListOrdered } from 'lucide-react';
import { ProjectQueue } from './ProjectQueue.tsx';
import { limitLabel } from '../goal-workspaces.ts';
import { AssignmentHistory, type HistoryProps } from './AssignmentHistory.tsx';
import type { Suggestion } from '../goal-workspaces.ts';
import type { RuntimeView } from '../types.ts';

type Props = {
  activity: HistoryProps;
  api: WorkbenchClient; runtime: RuntimeView | null; open: (run: string) => void; locked: boolean;
  ask: (draft: GoalDraft) => void; suggestion: Suggestion | null; resetSuggestion: () => void;
};
const review = { Paused: '已暂停', ActiveRoute: '有活动路线', Due: '待复盘', NotDue: '监管中', Unverifiable: '待核实' };

export function GoalWorkspaces({ api, runtime, open, ask, locked, suggestion, resetSuggestion, activity }: Props) {
  const [items, setItems] = useState<Goal[]>([]);
  const [selected, select] = useState('');
  const [editing, edit] = useState<Goal | null>(null);
  const [manage, setManage] = useState(false);
  const [queue, showQueue] = useState(false);
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<GoalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [issue, setIssue] = useState('');
  const home = runtime?.workspace ?? '';
  const current = items.find((item) => item.id === selected);
  const reload = () => refresh((v) => v + 1);
  useEffect(() => {
    let alive = true;
    setLoading(true); setIssue(''); setData(null);
    void api.goals().then(async (goals) => {
      if (!alive) return;
      setItems(goals);
      if (home) {
        const fresh = await readGoalData(api, home);
        if (alive) setData(fresh);
      }
    }).catch((error) => { if (alive) setIssue(error.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [api, home, revision]);

  function start(item: Goal) { resetSuggestion(); edit(item); }
  function complete(id: string) { edit(null); select(id); reload(); }
  const available = Boolean(data && !loading && home);
  return <div className="goal-page">
    <div className="goal-bar goal-tabs">
      <button aria-pressed={!manage && !queue} onClick={() => { if (manage) reload(); setManage(false); showQueue(false); }}><Layers3 />目标工作区</button>
      <button aria-pressed={queue} onClick={() => { if (!queue) reload(); setManage(false); showQueue(true); }}><ListOrdered />排队</button>
      <button aria-pressed={manage} onClick={() => { setManage(true); showQueue(false); }}><Settings2 />项目与监管</button>
      {!manage && <button className="tool" title="刷新工作区" aria-label="刷新工作区" disabled={loading} onClick={reload}><RefreshCw /></button>}
    </div>
    {queue && (available && data ? <ProjectQueue api={api} data={data} goals={items} home={home} reload={reload} /> :
      <p role="status">{issue || (loading ? '核对项目与预算…' : '主脑离线，无法核对排队状态。')}</p>)}
    <div hidden={manage || queue}>
      {loading && <p className="muted small" role="status">正在读取工作区…</p>}
      {!home && !loading && <p className="notice">主脑离线，当前仅可查看工作区。</p>}
      {issue && <p role="alert" className="form-error">{issue}</p>}
      {editing ? <GoalEditor initial={editing} data={data} home={home} api={api} ask={ask} cancel={() => edit(null)}
        complete={complete} locked={locked} suggestion={suggestion} /> :
        current ? <GoalDetail key={current.id + ':' + current.revision} api={api} runtime={runtime} reload={reload} activity={activity} item={current} data={data} back={() => select('')} edit={() => start(current)}
          ask={ask} locked={locked} /> :
        <section aria-label="全部工作区">
          <div className="goal-bar"><h1>我的工作区</h1>
            <button className="primary-button" onClick={() => start(newGoal(home))} disabled={!available || items.length >= 64}><Plus />新建工作区</button></div>
          {items.length ? <div className="goal-grid directory">{items.map((item) =>
            <button className="goal-tile" key={item.id} onClick={() => select(item.id)}>
              <span className="goal-bar"><strong>{item.name}</strong><ArrowUpRight /></span><span>{item.goal}</span>
              <span className="goal-counts"><Bot />{item.bots.length} Bot <Folder />{item.projects.length} 项目
                {!activity.history.issue && <><MessageSquare />{activity.history.views.filter((row) => row.item.target.id === item.id && row.item.workspace === item.workspace).length} 交办</>}
              </span>
            </button>)}</div> : !loading && !issue && <div className="goal-empty"><Layers3 /><h2>第一个工作区，想做什么？</h2>
              <div className="goal-actions">{['产品研发', '自媒体工作室', '写作', '知识库维护'].map((name) =>
                <button key={name} className="secondary-button" disabled={!available} onClick={() => start({ ...newGoal(home), name })}><Plus />{name}</button>)}</div>
            </div>}
          {data && <ReviewQueue data={data} items={items} select={select} />}
        </section>}
    </div>
    <div hidden={!manage}><WorkspaceView api={api} runtime={runtime} open={open} /></div>
  </div>;
}

function ReviewQueue({ data, items, select }: { data: GoalData; items: Goal[]; select: (id: string) => void }) {
  const due = items.flatMap((item) => item.projects.flatMap((id) => {
    const project = projectInScope(data, item.workspace, id);
    const status = data.status.projects.find((view) => view.project === id);
    return project && status && ['Due', 'ActiveRoute', 'Unverifiable'].includes(status.review)
      ? [{ item, project, status }] : [];
  }));
  if (!due.length) return null;
  return <section className="goal-queue"><h2><Workflow />项目动态</h2>
    {due.map(({ item, project, status }) => <button key={item.id + ':' + project.reference} className="goal-project" onClick={() => select(item.id)}>
      <span><strong>{project.summary}</strong><small>{item.name}</small></span>
      <span>{review[status.review]}</span><ChevronRight /></button>)}
  </section>;
}

function GoalDetail({ item, data, back, edit, ask, locked, activity, api, runtime, reload }: {
  api: WorkbenchClient; runtime: RuntimeView | null; reload: () => void;
  activity: HistoryProps;
  item: Goal; data: GoalData | null; back: () => void; edit: () => void; ask: (draft: GoalDraft) => void; locked: boolean;
}) {
  const [project, chooseProject] = useState('');
  const [profile, showProfile] = useState<Role | null>(null);
  const [problem, setProblem] = useState('');
  const valid = Boolean(data?.scopes.includes(item.workspace) && item.projects.every((ref) => projectInScope(data, item.workspace, ref)));
  function send(role?: Role, ref?: string) {
    if (!data) return;
    try { ask(delegate(data, item, role, ref)); setProblem(''); }
    catch (error) { setProblem((error as Error).message); }
  }
  if (profile) return <BotProfile key={JSON.stringify([item.id,item.revision,profile.name])} api={api} goal={item} role={profile} runtime={runtime} data={data}
    reload={reload} back={() => showProfile(null)} activity={activity} locked={locked} ask={ask} initialProject={project} />;
  return <article className="goal-detail">
    <div className="goal-bar"><button className="tool" aria-label="返回工作区" title="返回工作区" onClick={back}><ArrowLeft /></button>
      <h1>{item.name}</h1><button disabled={!data} className="secondary-button" onClick={edit}><Pencil />编辑</button></div>
    <p className="goal-summary">{item.goal}</p>
    <div className="goal-bar"><span className="goal-scope">{item.workspace}</span>
      <button className="primary-button" disabled={locked || !valid} onClick={() => send()}><MessageSquare />与主脑讨论</button></div>
    {data && !valid && <p role="alert" className="form-error">工作范围或关联项目失效，请检查配置。</p>}
    {problem && <p className="form-error" role="alert">{problem}</p>}
    <AssignmentHistory {...activity} goal={item} locked={locked} />
    <section><div className="goal-bar"><h2><Bot />Bot 团队 <small>{item.bots.length}</small></h2>
      {item.bots.length > 0 && item.projects.length > 0 && <select aria-label="Bot 交办项目" value={project} onChange={(e) => chooseProject(e.target.value)}>
        <option value="">独立交办</option>{item.projects.map((ref) => <option key={ref} value={ref}>{data && projectInScope(data, item.workspace, ref)?.summary || ref}</option>)}</select>}</div>
      {item.bots.length ? <div className="goal-grid">{item.bots.map((bot) => <div className="goal-tile bot-tile" key={bot.name}>
        <button className="bot-open" onClick={() => showProfile(bot)} aria-label={'查看 Bot 档案 ' + bot.name}>
          <span><Bot size={18} /><strong>{bot.name}</strong></span><span>{bot.duty}</span>
        </button>
        <div className="goal-bar"><small>{bot.controls?.paused ? '已暂停接单' : limitLabel(bot)}</small>
          <button className="tool" aria-label={'交办给 ' + bot.name} title={bot.controls?.paused ? '已暂停接单' : '交办给 ' + bot.name}
            disabled={!valid || locked || bot.controls?.paused} onClick={() => send(bot, project || undefined)}><ArrowUpRight /></button>
        </div></div>)}</div> :
        <button className="text-button" disabled={!data} onClick={edit}><Plus />添加 Bot</button>}
    </section>
    <section><h2><Folder />项目 <small>{item.projects.length}</small></h2>
      {item.projects.map((ref) => {
        const linked = data && projectInScope(data, item.workspace, ref);
        const state = linked && data?.status.projects.find((view) => view.project === ref);
        return <button className="goal-project" key={ref} disabled={!valid || locked} onClick={() => send(undefined, ref)}>
          <span><strong>{linked?.summary ?? ref}</strong><small>{linked && ref}</small></span>
          <span>{state ? review[state.review] : '待核实'}</span><ChevronRight /></button>;
      })}
      {!item.projects.length && <button className="text-button" disabled={!data} onClick={edit}><Plus />关联项目</button>}
    </section>
    <section><h2><Workflow />工作流程与完成标准</h2>
      {item.workflow ? <p>{item.workflow}</p> : <button className="text-button" disabled={!data} onClick={edit}><Plus />设置工作流程</button>}
    </section>
  </article>;
}
