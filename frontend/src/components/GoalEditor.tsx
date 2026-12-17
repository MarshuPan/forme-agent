import { useState, type FormEvent } from 'react';
import { ArrowLeft, Bot, Check, Plus, Sparkles, Trash2 } from 'lucide-react';
import { newKey, type WorkbenchClient } from '../api/client.ts';
import { assertScope, goalError, parsePlan, planDraft, projectInScope, readGoalData } from '../goal-workspaces.ts';
import { matchesPlan, mergePlan, type Goal, type GoalData, type GoalDraft, type Role, type Suggestion } from '../goal-workspaces.ts';
import { useProjectCommand } from './project-command.ts';

type Props = {
  api: WorkbenchClient; data: GoalData | null; home: string; initial: Goal; suggestion: Suggestion | null;
  cancel: () => void; complete: (id: string) => void; ask: (draft: GoalDraft) => void; locked: boolean;
};
const localOnly = () => {};

export function GoalEditor({ api, data, home, initial, cancel, complete, ask, locked, suggestion }: Props) {
  const [item, setItem] = useState(initial);
  const [note, setNote] = useState('');
  const [input, setInput] = useState('');
  const mutation = useProjectCommand<Goal>('goal', localOnly);
  const { busy, pending, conflict } = mutation.operation;
  const projects = data ? Object.keys(data.ledger.projects).filter((ref) => projectInScope(data, item.workspace, ref)) : [];
  const validScope = Boolean(data?.scopes.includes(item.workspace));
  const edit = (patch: Partial<Goal>) => { setItem({ ...item, ...patch }); setNote(''); };
  function updateRole(index: number, patch: Partial<Role>) {
    edit({ bots: item.bots.map((bot, i) => i === index ? { ...bot, ...patch } : bot) });
  }
  function plan() {
    try { ask(planDraft(item)); setNote(''); }
    catch (error) { setNote((error as Error).message); }
  }
  function applyPlan(value: string) {
    try { edit(mergePlan(item, parsePlan(value))); setInput(''); }
    catch (error) { setNote((error as Error).message); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || conflict) return;
    setNote('');
    const confirmed = await mutation.run(async () => {
      const goal = { ...item, name: item.name.trim(), goal: item.goal.trim(), workflow: item.workflow.trim(),
        bots: item.bots.map((bot) => ({ ...bot, name: bot.name.trim(), duty: bot.duty.trim() })) };
      const error = goalError(goal);
      if (error) throw new Error(error);
      assertScope(await readGoalData(api, home), goal);
      return { key: newKey('goal'), payload: goal };
    }, ({ payload, key }) => api.saveGoal(payload, key));
    if (confirmed) complete(item.id);
  }
  return <form className="goal-editor" onSubmit={save}>
    <div className="goal-bar"><button type="button" className="tool" title="取消编辑" aria-label="取消编辑" disabled={busy || pending} onClick={cancel}><ArrowLeft /></button>
      <h1>{item.revision ? '编辑工作区' : '新建工作区'}</h1></div>
    <fieldset disabled={busy || pending || !home}>
      <div className="goal-pair"><label>工作区名称<input required value={item.name} placeholder="自媒体工作室" onChange={(e) => edit({ name: e.target.value })} /></label>
        <label>工作范围<select disabled={Boolean(item.revision)} value={item.workspace} onChange={(e) => edit({ workspace: e.target.value, projects: [] })}>
          {!validScope && <option value={item.workspace}>{item.workspace}（不可用）</option>}
          {data?.scopes.map((scope) => <option key={scope}>{scope}</option>)}</select></label></div>
      <label>长期目标<textarea required rows={3} value={item.goal} placeholder="每周发布两篇有一手资料支撑的专栏，每月复盘读者反馈。" onChange={(e) => edit({ goal: e.target.value })} /></label>
      <div className="goal-actions"><button type="button" className="secondary-button" disabled={locked || !validScope || !item.goal.trim()} onClick={plan}><Sparkles />让主脑规划团队</button></div>
      {suggestion && (matchesPlan(item, suggestion.source) ? <section className="goal-proposal"><h2>主脑建议</h2>
        <PlanPreview answer={suggestion.answer} />
        <button type="button" className="secondary-button" onClick={() => applyPlan(suggestion.answer)}>合并团队并更新流程</button></section>
        : <p className="notice">建议与当前目标或范围不一致，请重新规划。</p>)}
      <details><summary>从对话导入方案</summary><textarea aria-label="主脑建议 JSON" placeholder="粘贴主脑给出的 JSON" value={input} onChange={(e) => setInput(e.target.value)} />
        <button type="button" className="secondary-button" disabled={!input.trim()} onClick={() => applyPlan(input)}>合并团队并更新流程</button></details>
      <label>工作流程与完成标准<textarea value={item.workflow} rows={4} placeholder="选题 → 采访 → 撰稿 → 复核来源 → 发布前确认" onChange={(e) => edit({ workflow: e.target.value })} /></label>
      <div className="goal-bar"><h2>Bot 团队 · {item.bots.length}</h2>
        <button type="button" className="secondary-button" disabled={item.bots.length >= 16} onClick={() => edit({ bots: [...item.bots, { schema_version: 1, name: '', duty: '' }] })}><Plus />添加 Bot</button></div>
      {item.bots.map((role, index) => <div key={index} className="goal-role-editor"><Bot />
        <input required aria-label={'Bot 名称 ' + (index + 1)} placeholder="角色名称" value={role.name} onChange={(e) => updateRole(index, { name: e.target.value })} />
        <textarea required aria-label={'Bot 职责 ' + (index + 1)} placeholder="职责与交付物" rows={2} value={role.duty} onChange={(e) => updateRole(index, { duty: e.target.value })} />
        <button type="button" className="tool" title="移除 Bot" aria-label={'移除 Bot ' + (index + 1)} onClick={() => edit({ bots: item.bots.filter((_, i) => i !== index) })}><Trash2 /></button></div>)}
      <h2>关联项目 · {item.projects.length}</h2>
      {!projects.length && !item.projects.length && <span className="muted small">当前范围暂无登记项目</span>}
      {[...new Set([...projects, ...item.projects])].map((ref) => <label key={ref} className="inline-check">
        <input type="checkbox" checked={item.projects.includes(ref)} disabled={!item.projects.includes(ref) && item.projects.length >= 64}
          onChange={(e) => edit({ projects: e.target.checked ? [...item.projects, ref] : item.projects.filter((value) => value !== ref) })} />
        {projects.includes(ref) ? data?.ledger.projects[ref].summary : '项目不可用，请取消关联'} · {ref}</label>)}
    </fieldset>
    {(note || mutation.error) && <p role="alert" className="form-error">{note || mutation.error}</p>}
    <div className="goal-actions">
      {conflict ? <button type="button" className="secondary-button" onClick={() => { mutation.reloadConflict(); complete(initial.revision ? initial.id : ''); }}>放弃本地修改并重新读取</button> :
        <button className="primary-button" disabled={busy || (!pending && !validScope)}><Check />{busy ? '保存中…' : pending ? '核实原保存命令' : '保存工作区'}</button>}
      <button type="button" className="text-button" disabled={busy || pending} onClick={cancel}>取消</button>
    </div>
  </form>;
}

export function PlanPreview({ answer }: { answer: string }) {
  try {
    const plan = parsePlan(answer);
    return <div className="plan-preview">
      <p>{plan.workflow}</p>
      {plan.bots.map((bot) => <p key={bot.name}><strong>{bot.name}</strong>　{bot.duty}</p>)}
      <details><summary>查看原文</summary><pre>{answer}</pre></details>
    </div>;
  } catch { return <div className="message-text">{answer}</div>; }
}
