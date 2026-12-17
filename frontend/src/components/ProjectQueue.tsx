import { useEffect, useState, type FormEvent } from 'react';
import { Check, ListOrdered, RefreshCw } from 'lucide-react';
import { newKey, type WorkbenchClient } from '../api/client.ts';
import type { WorkspaceCharterChangedPayload, WorkspaceCharterRecord } from '../types.ts';
import type { Goal, GoalData } from '../goal-workspaces.ts';
import { projectRows, priorityGroups, queueRecord, queueSettings, queueState, type QueueSettings } from '../project-queue.ts';
import { useProjectCommand } from './project-command.ts';

type Props = { api: WorkbenchClient; data: GoalData; goals: Goal[]; home: string; reload: () => void };
type View = { base: WorkspaceCharterRecord; saved: QueueSettings };
const noop = () => {};
const choices = ['最低','较低','普通','优先','最高'].map((label,i)=><option key={label} value={i+1}>{label}</option>);
export function ProjectQueue({ api, data, goals, home, reload }: Props) {
  const [scope, select] = useState(home);
  const [view, setView] = useState<View | null>(null);
  const [values, edit] = useState<QueueSettings | null>(null);
  const [loading, load] = useState(true);
  const [error, warn] = useState('');
  const [status, notify] = useState('');
  const mutation = useProjectCommand<WorkspaceCharterChangedPayload>('queue', noop);
  const { busy, pending, conflict } = mutation.operation;
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setView(null); edit(null); load(true); warn('');
    void api.charter(scope).then(base => {
      if (!active) return;
      if (!base) { warn('此范围还没有工作区章程，请先在项目与监管中登记。'); return; }
      if (base.schema_version !== 1 || base.workspace !== scope || base.actor !== 'Owner' ||
          !Number.isSafeInteger(base.version) || base.version < 1) throw new Error('章程范围或版本无法核实。');
      const saved = queueSettings(base);
      projectRows(scope,data,goals,saved.levels);
      setView({ base, saved }); edit(saved);
    }).catch(e => { if (active) warn(e.message); }).finally(() => { if (active) load(false); });
    return () => { active = false; };
  }, [api,scope,revision,data,goals]);
  const rows = values && view && view.base.workspace === scope ? projectRows(scope,data,goals,values.levels) : [];
  const active = new Set(rows.flatMap(r=>r.view.active_routes));
  const groups = values ? priorityGroups(scope,goals,rows.map(r=>r.item.reference),values.levels) : [];
  function change(patch: Partial<QueueSettings>) {
    if (values) edit({ ...values, ...patch });
    notify('');
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!values || !view || busy || conflict) return;
    const saved = await mutation.run(async () => {
      const key = newKey('queue');
      const record = queueRecord(view.base,values);
      return { key, payload: await api.prepareCharter(scope,record,view.base.version,key) };
    }, async ({key,payload}) => {
      await api.updateCharter(payload.charter.workspace,payload,key);
      const current = await api.charter(payload.charter.workspace);
      if (!current || current.workspace !== payload.charter.workspace || current.digest !== payload.charter.digest || current.version !== payload.committed_version)
        throw Object.assign(new Error('当前章程已更新，请重新读取。'), { status: 409 });
    });
    if (saved) { notify('已保存并核对章程'); refresh(n=>n+1); }
  }
  return <section className="project-queue">
    <div className="goal-bar">
      <h1>项目排队</h1>
      <select aria-label="执行范围" disabled={pending || busy} value={scope}
        onChange={e=>{ select(e.target.value); notify(''); }}>
        {data.scopes.map(s=><option key={s}>{s}</option>)}
      </select>
      <button className="tool" aria-label="刷新队列" title="刷新队列" disabled={pending || busy} onClick={reload}><RefreshCw /></button>
    </div>
    {loading && <p role="status">读取章程…</p>}
    {(error || mutation.error) && <p role="alert" className="form-error">{error || mutation.error}</p>}
    {status && <p role="status">{status}</p>}
    {values && view && view.base.workspace === scope && <form onSubmit={save}>
      <fieldset disabled={busy || pending}>
        <div className="goal-bar">
          <label><input type="checkbox" checked={values.enabled} onChange={e=>change({enabled:e.target.checked})} /> 启用范围限额</label>
          <small>{rows.length} 个项目 · {active.size} 条活动路线 · 章程 v{view.base.version}</small>
        </div>
        {values.enabled && <div className="queue-bounds">
          <label>同时保留路线<input type="number" required min={1} max={16} value={values.slots} onChange={e=>change({slots:e.target.value})} /></label>
          <label>合计预算上限<input type="number" required min={1} max={1000000} value={values.budget} onChange={e=>change({budget:e.target.value})} /></label>
        </div>}
        {!!groups.length && <div className="queue-groups">
          <h2>按目标调整</h2>
          {groups.map(({goal,refs,shared,missing,value})=><div key={goal.id} className="goal-bar">
            <span>{goal.name}<small>{refs.length} 项{missing ? ' · 未登记 '+missing+' 项' : ''}</small>
              {!!shared.length && <small>同时影响共用项目 {shared.join('、')}</small>}</span>
            <select disabled={!refs.length} aria-label={goal.name+'整体优先级'} value={value}
              onChange={e=>{
                const levels = new Map(values.levels);
                for (const ref of refs) levels.set(ref,Number(e.target.value));
                change({levels});
              }}>
              {!value && <option disabled value={0}>{refs.length?'各不相同':'无项目'}</option>}
              {choices}
            </select>
          </div>)}
        </div>}
        <h2><ListOrdered />优先顺序</h2>
        {rows.map(({ item,view: state,owners,priority },index)=><div className="queue-line" key={item.reference}>
          <small>{index+1}</small>
          <div><span><strong>{item.summary}</strong><small>{owners.join('、') || item.reference} · {item.budget_units} 单位</small>
            {item.deadline != null && <small>截止 {new Date(item.deadline).toLocaleString('zh-CN')}</small>}</span>
            <details><summary>{item.scope}</summary>{item.reference}
              {state.active_routes.map(ref=><p key={ref}>{ref}</p>)}
              {state.evidence.map(ref=><p key={ref}>{ref}</p>)}
            </details></div>
          <span className="queue-state">{queueState(state)}</span>
          <select aria-label={item.summary + '优先级'} value={priority}
            onChange={e=>change({levels:new Map(values.levels).set(item.reference,Number(e.target.value))})}>
            {choices}
          </select>
        </div>)}
        {!rows.length && <p>当前范围尚未登记项目。</p>}
      </fieldset>
      <div className="goal-bar"><small>{values !== view.saved ? '顺序为草稿，状态取自上次刷新' : '下次主脑巡视时规划'}</small>
        {conflict ? <button className="secondary-button" type="button" onClick={reload}>重新读取</button> :
          <button className="primary-button" disabled={busy || (!pending && values === view.saved)}>
            <Check />{busy ? '核实中…' : pending ? '核实原命令' : '保存排队规则'}</button>}
      </div>
    </form>}
  </section>;
}
