import { useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, Bot, CalendarClock, Check, Cpu, History, SlidersHorizontal, ShieldCheck } from 'lucide-react';
import { BotPlans } from './BotPlans.tsx';
import { Files, Activity } from 'lucide-react';
import { BotRecords } from './BotRecords.tsx';
import { BotAccess } from './BotAccess.tsx';
import { BotCapabilities } from './BotCapabilities.tsx';
import { newKey, type WorkbenchClient } from '../api/client.ts';
import { delegate, goalError, projectInScope, roleControls, type Goal, type GoalData, type GoalDraft, type Role } from '../goal-workspaces.ts';
import type { RuntimeView } from '../types.ts';
import { AssignmentHistory, type HistoryProps } from './AssignmentHistory.tsx';
import { useProjectCommand } from './project-command.ts';

type Props = {
  api: WorkbenchClient; goal: Goal; role: Role; data: GoalData | null; runtime: RuntimeView | null;
  reload: () => void; back: () => void; activity: HistoryProps; locked: boolean;
  ask: (draft: GoalDraft) => void; initialProject: string;
};
const pages = [['档案', SlidersHorizontal], ['交办记录', History], ['能力', ShieldCheck], ['运行环境', Cpu],
  ['活动', Activity], ['资料与记忆', Files], ['计划', CalendarClock]] as const;
const localOnly = () => {};

export function BotProfile({ api, goal, role, data, runtime, reload, back, activity, locked, ask, initialProject }: Props) {
  const [tab, setTab] = useState(0);
  const [project, setProject] = useState(initialProject);
  const [issue, setIssue] = useState('');
  const original = roleControls(role);
  const [duty, setDuty] = useState(role.duty);
  const [deliverable, setDeliverable] = useState(original.deliverable);
  const [soul, setSoul] = useState(original.profile?.soul ?? '');
  const [preferences, setPreferences] = useState(original.profile?.preferences ?? '');
  const [paused, setPaused] = useState(original.paused);
  const [limit, setLimit] = useState(String(original.action_limit ?? ''));
  const changed = duty !== role.duty || deliverable !== original.deliverable ||
    soul !== (original.profile?.soul ?? '') || preferences !== (original.profile?.preferences ?? '') ||
    paused !== original.paused || limit !== String(original.action_limit ?? '');
  const mutation = useProjectCommand<Goal>('bot', localOnly);
  const { busy, pending, conflict } = mutation.operation;
  const frozen = busy || pending;
  function handoff() {
    if (!data || changed || frozen || locked) return;
    try { ask(delegate(data, goal, role, project || undefined)); setIssue(''); }
    catch (error) { setIssue((error as Error).message); }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || conflict) return;
    setIssue('');
    const saved = await mutation.run(() => {
      const updated: Role = { ...role, duty: duty.trim(), controls: {
        ...original,
        schema_version: 1, deliverable: deliverable.trim(), paused, action_limit: limit === '' ? null : Number(limit),
        profile: { schema_version: 1, soul: soul.trim(), preferences: preferences.trim() },
      } };
      const payload = { ...goal, bots: goal.bots.map((bot) => bot === role ? updated : bot) };
      const error = goalError(payload);
      if (error) throw new Error(error);
      return { key: newKey('bot'), payload };
    }, ({ payload, key }) => api.saveGoal(payload, key));
    if (saved) { back(); reload(); }
  }
  return <article className="goal-detail bot-profile">
    <div className="goal-actions">
      <button className="tool" title="返回团队" aria-label="返回团队" disabled={frozen} onClick={back}><ArrowLeft /></button>
      <small>{goal.name} / Bot 团队</small>
    </div>
    <div className="goal-bar bot-identity">
      <h1><Bot size={23} />{role.name}</h1>
      <small>{original.paused ? '已暂停接单' : '接单中'}</small>
      <div className="goal-actions">
        {goal.projects.length > 0 && <select aria-label="交办项目" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">独立交办</option>
          {goal.projects.map((id) => <option key={id} value={id}>{data && projectInScope(data, goal.workspace, id)?.summary || id}</option>)}
        </select>}
        <button className="primary-button" onClick={handoff} disabled={!data || locked || changed || original.paused || frozen}>
          交办任务<ArrowUpRight /></button>
      </div>
    </div>
    <nav className="goal-actions goal-tabs" aria-label="Bot 档案">
      {pages.map(([label, Icon], index) => <button key={label} aria-pressed={tab === index} onClick={() => setTab(index)}><Icon />{label}</button>)}
    </nav>
    {(issue || mutation.error) && <p role="alert" className="form-error">{issue || mutation.error}</p>}
    <form className="goal-editor" hidden={tab !== 0} onSubmit={save}>
      <fieldset disabled={frozen}>
        <label>职责<textarea rows={3} required value={duty} onChange={(e) => setDuty(e.target.value)} /></label>
        <label>灵魂<textarea name="soul" rows={3} placeholder="你看重什么，遇到分歧时怎样判断" value={soul} onChange={(e) => setSoul(e.target.value)} /></label>
        <label>工作偏好<textarea name="preferences" rows={2} placeholder="先给结论，待核实的问题单独列出" value={preferences} onChange={(e) => setPreferences(e.target.value)} /></label>
        <label>交付要求<textarea rows={3} placeholder="逐条列出结论、原始出处和仍需核实的问题。" value={deliverable}
          onChange={(e) => setDeliverable(e.target.value)} /></label>
        <div className="bot-setting">
          <label htmlFor="bot-limit">每轮工具动作上限<small>留空沿用主脑预算，填 0 仍可对话</small></label>
          <input id="bot-limit" type="number" min="0" max="100" step="1" placeholder="默认" value={limit} onChange={(e) => setLimit(e.target.value)} />
        </div>
        <div className="bot-setting">
          <label htmlFor="bot-pause">暂停接单<small>暂停新交办与追问，已受理的任务继续运行</small></label>
          <input id="bot-pause" type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
        </div>
      </fieldset>
      <div className="goal-actions">
        {conflict ? <button type="button" className="secondary-button" onClick={() => { mutation.reloadConflict(); back(); reload(); }}>放弃修改并重新读取</button> :
          <button className="primary-button" disabled={busy || (!changed && !pending)}><Check />{busy ? '保存中…' : pending ? '核实原保存命令' : '保存 Bot'}</button>}
        <button type="button" className="text-button" onClick={back} disabled={frozen}>取消</button>
        {changed && !frozen && <small>有未保存的修改</small>}
      </div>
    </form>
    {tab === 1 && <AssignmentHistory {...activity} goal={goal} locked={locked || frozen} role={role} />}
    {tab === 2 && <BotCapabilities api={api} goal={goal} role={role} activity={activity} locked={locked || frozen} />}
    {(tab === 4 || tab === 5) && <BotRecords key={tab} files={tab === 5} api={api} goal={goal} role={role}
      activity={activity} locked={locked || frozen || changed} />}
    <BotPlans active={tab === 6} api={api} goal={goal} role={role} activity={activity} locked={locked || frozen || changed} />
    {tab === 3 && <div className="bot-runtime">
      <BotAccess api={api} goal={goal} role={role} activity={activity} locked={locked || frozen || changed} />
      <h2>执行范围</h2><p>{goal.workspace}</p>
      {!runtime ? <p role="status">主脑暂不可用</p> : <>
        <h2>主脑配置</h2><p>{runtime.agent_profile}</p>
        <h2>已登记的模型配置</h2><p>{runtime.model_profiles.join(' · ') || '暂无配置'}</p>
        <h2>共享服务</h2>
        {!runtime.service_states.length && <p>暂无服务状态</p>}
        {runtime.service_states.map((service) => <div className="bot-setting" key={service.name}>
          <span>{service.name}{service.reason && <small>{service.reason}</small>}</span><span>{service.status}</span>
        </div>)}
      </>}
    </div>}
  </article>;
}
