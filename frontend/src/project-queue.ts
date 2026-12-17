import type { Goal, GoalData } from './goal-workspaces.ts';
import { projectInScope } from './goal-workspaces.ts';
import { charterRulesError } from './workspace-charter.ts';
import type { WorkspaceCharterRecord, WorkspaceProjectControlView } from './types.ts';

export type QueueSettings = { enabled: boolean; slots: string; budget: string; levels: Map<string, number> };
export function priorityGroups(scope:string, goals:Goal[], registered:string[], levels:Map<string,number>) {
  const available = new Set(registered);
  const targets = goals.filter(g=>g.workspace===scope && g.projects.length);
  const counts = new Map<string,number>();
  for(const goal of targets) for(const ref of new Set(goal.projects)) counts.set(ref,(counts.get(ref)??0)+1);
  return targets.map(goal=>{
    const refs = [...new Set(goal.projects)].filter(ref=>available.has(ref));
    const priorities = new Set(refs.map(ref=>levels.get(ref)??3));
    return { goal,refs,shared:refs.filter(ref=>counts.get(ref)!>1), missing:goal.projects.length-refs.length,
      value:priorities.size===1 ? (levels.get(refs[0])??3) : 0 };
  });
}
export function queueSettings(base: WorkspaceCharterRecord): QueueSettings {
  const result: QueueSettings = { enabled: false, slots: '2', budget: '32', levels: new Map() };
  const invalid = charterRulesError(base.workspace,base.constraints,base.prohibitions);
  if (invalid) throw new Error(invalid);
  for (const text of base.constraints) {
    if (text.startsWith('queue:')) {
      const [, slots, budget] = text.split(':');
      Object.assign(result,{ enabled:true,slots,budget });
    } else if (text.startsWith('priority:')) result.levels.set(text.slice(11), Number(text[9]));
  }
  return result;
}

export function queueRecord(base: WorkspaceCharterRecord, values: QueueSettings) {
  const constraints = base.constraints.filter(line => !line.startsWith('queue:') && !line.startsWith('priority:'));
  if (values.enabled) constraints.push('queue:' + values.slots + ':' + values.budget);
  for (const [project, level] of values.levels) if (level !== 3) constraints.push('priority:' + level + ':' + project);
  const problem = charterRulesError(base.workspace, constraints, base.prohibitions);
  if (problem) throw new Error(problem);
  return { ...base, constraints };
}

const review = { ActiveRoute:'路线已占用', Paused:'已暂停', Due:'待规划', NotDue:'未到期', Unverifiable:'待核实' };
const holds = new Map([['queue-slots','等待名额'],['queue-budget','等待预算'],['queue-scope','范围冲突'],['queue-unknown-project','待核实']]);
export function queueState(view: WorkspaceProjectControlView) {
  return view.reasons.map(reason=>holds.get(reason)).find(Boolean) ?? review[view.review] ?? '待核实';
}

export function projectRows(scope: string, data: GoalData, goals: Goal[], levels: Map<string, number>) {
  if (data.ledger.revision !== data.status.revision) throw new Error('项目状态已变化。');
  const rows = data.status.projects.filter(view=>view.workspace === scope).map(view=>{
    const item = projectInScope(data,scope,view.project);
    if (!item || !Number.isSafeInteger(item.budget_units) || item.budget_units <= 0 ||
        (item.deadline != null && !Number.isSafeInteger(item.deadline))) throw new Error('项目范围或预算无法核实。');
    const owners = goals.filter(g=>g.workspace===scope && g.projects.includes(item.reference)).map(g=>g.name);
    return { item, view, owners, priority: levels.get(item.reference) ?? 3 };
  });
  return rows.sort((a,b) => b.priority - a.priority || (a.item.deadline ?? Infinity) - (b.item.deadline ?? Infinity) ||
    (a.item.reference < b.item.reference ? -1 : Number(a.item.reference > b.item.reference)));
}
