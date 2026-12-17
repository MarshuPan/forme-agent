import { useEffect, useState, type FormEvent } from 'react';
import { Check, RefreshCw, ShieldCheck } from 'lucide-react';
import { newKey, type WorkbenchClient } from '../api/client.ts';
import { accessRecord, botKey, readAccess, type Access } from '../bot-access.ts';
import { belongsToBot } from '../bot-capabilities.ts';
import type { Goal, Role } from '../goal-workspaces.ts';
import type { WorkspaceCharterChangedPayload, WorkspaceCharterRecord } from '../types.ts';
import type { HistoryProps } from './AssignmentHistory.tsx';
import { useProjectCommand } from './project-command.ts';

type Props = { api: WorkbenchClient; goal: Goal; role: Role; activity: HistoryProps; locked: boolean };
const noop = () => {};
export function BotAccess({ api, goal, role, activity, locked }: Props) {
  const [view, setView] = useState<{ base:WorkspaceCharterRecord; key:string; saved:Access } | null>(null);
  const [access, change] = useState<Access | null>(null);
  const [version, reload] = useState(0);
  const [error, warn] = useState('');
  const [message, notify] = useState('');
  const mutation = useProjectCommand<WorkspaceCharterChangedPayload>('bot-access', noop);
  const { busy, pending, conflict } = mutation.operation;
  const { history } = activity;
  const sessions = history.views.filter(row=>belongsToBot(row,goal,role)).map(row=>row.item.session);
  useEffect(() => {
    let active = true;
    setView(null); warn(''); change(null);
    void Promise.all([api.charter(goal.workspace),botKey(goal,role)]).then(([base,key]) => {
      if (!active) return;
      if (!base) { warn('当前范围尚未登记工作区章程。'); return; }
      if (base.schema_version !== 1 || base.actor !== 'Owner' || base.workspace !== goal.workspace ||
          !Number.isSafeInteger(base.version) || base.version < 1) throw new Error('章程归属或版本无法核实。');
      const saved = readAccess(base,key);
      setView({ base,key,saved }); change(saved);
    }).catch(e => { if (active) warn(e.message); });
    return () => { active=false; };
  },[api,goal,role,version]);
  const patch = (value:Partial<Access>) => { if (access) change({ ...access,...value }); notify(''); };
  const frozen = locked || busy || pending || !!history.issue || history.loading;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!view || !access || busy || conflict) return;
    const saved = await mutation.run(async()=>{
      if (frozen) throw new Error('当前不可提交。');
      const key = newKey('role-guard');
      const current = (await api.goals()).find(g=>g.id===goal.id);
      if (current?.revision !== goal.revision || current.workspace !== goal.workspace) throw new Error('角色已变化，请刷新工作区。');
      const record = accessRecord(view.base,view.key,access,sessions);
      return { key,payload:await api.prepareCharter(goal.workspace,record,view.base.version,key) };
    },async ({key,payload})=>{
      await api.updateCharter(goal.workspace,payload,key);
      const read = await api.charter(goal.workspace);
      if (!read || read.workspace !== goal.workspace || read.version !== payload.committed_version || read.digest !== payload.charter.digest)
        throw Object.assign(new Error('章程版本已变化，请重新核实。'),{status:409});
    });
    if (saved) { notify('已核对最新限制'); reload(n=>n+1); }
  }
  const scoped = access && (access.mode === 'local' || access.mode === 'peer');
  return <form className="goal-editor bot-access" onSubmit={save}>
    <div className="goal-bar">
      <h2><ShieldCheck />执行限制</h2>
      {view && <small>章程 v{view.base.version} · {sessions.length} 个交办</small>}
      <button className="tool" aria-label="重新核对限制" title="重新核对限制" disabled={busy || (pending && !conflict)}
        type="button" onClick={()=>{ if (conflict) mutation.reloadConflict(); reload(n=>n+1); notify(''); }}><RefreshCw /></button>
    </div>
    {(error || mutation.error || history.issue) && <p className="form-error" role="alert">{error || mutation.error || history.issue}</p>}
    {view && access && <>
      <fieldset disabled={frozen}>
        <label>执行位置<select name="location" value={access.mode} onChange={e=>patch({mode:e.target.value as Access['mode']})}>
          <option value="inherit">沿用主脑策略</option><option value="blocked">禁用工具动作</option>
          <option value="local">仅本机</option><option value="peer">仅指定受信执行端</option>
        </select></label>
        {access.mode === 'peer' && <label>受信执行端编号<input required name="peer" value={access.peer}
          placeholder="peer:office" onChange={e=>patch({peer:e.target.value})} />
          <small>仅限制已登记的远端动作 · 连接和执行以主脑回执为准</small></label>}
        {scoped && <label>允许的能力引用<textarea rows={3} name="capabilities" value={access.capabilities}
          onChange={e=>patch({capabilities:e.target.value})} placeholder="每行一项，留空禁止全部动作" />
          <small>仍须通过主脑权限与审批检查</small></label>}
        {access.mode === 'inherit' && view.saved.mode !== 'inherit' && <p className="notice">将移除此角色的额外限制。</p>}
      </fieldset>
      <div className="goal-bar">
        {message && <small role="status">{message}</small>}
        <button className="primary-button" disabled={busy || conflict || (!pending && (access===view.saved || frozen))}>
          <Check />{busy ? '核对中…' : pending ? '核实原命令' : '保存执行限制'}</button>
      </div>
    </>}
  </form>;
}
