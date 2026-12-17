import type { Goal, Role } from './goal-workspaces.ts';
import type { WorkspaceCharterRecord } from './types.ts';
import { charterRulesError } from './workspace-charter.ts';
export type Access = { mode: 'inherit' | 'local' | 'blocked' | 'peer'; peer: string; capabilities: string };

export async function botKey(goal: Goal, role: Role): Promise<string> {
  if (!goal.bots.includes(role) || !goal.revision) throw new Error('角色未登记。');
  const bytes = new TextEncoder().encode(JSON.stringify([goal.workspace,goal.id,role.name,String(role.since_revision ?? 1)]));
  const id = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(id), b => b.toString(16).padStart(2,'0')).join('');
}

export function readAccess(base: WorkspaceCharterRecord, key: string): Access {
  const error = charterRulesError(base.workspace,base.constraints,base.prohibitions);
  if (error) throw new Error(error);
  const run = 'bot-run:' + key + ':', allow = 'bot-allow:' + key + ':';
  const target = base.constraints.find(s=>s.startsWith(run))?.slice(run.length);
  return { mode: target === 'blocked' || target === 'local' ? target : target ? 'peer' : 'inherit',
    peer: target?.startsWith('peer:') ? target.slice(5) : '',
    capabilities:base.constraints.filter(s=>s.startsWith(allow)).map(s=>s.slice(allow.length)).join('\n') };
}

export function accessRecord(base: WorkspaceCharterRecord, key: string, access: Access, sessions: string[]) {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('角色身份无法核实。');
  const constraints = base.constraints.filter(line => !['bot-run:','bot-allow:','bot-map:'].some(t=>line.startsWith(t + key + ':')));
  if (access.mode !== 'inherit') {
    const target = access.mode === 'peer' ? 'peer:' + access.peer.trim() : access.mode;
    constraints.push('bot-run:' + key + ':' + target);
    if (access.mode !== 'blocked') {
      const caps = new Set(access.capabilities.split('\n').map(line=>line.trim()).filter(Boolean));
      for (const cap of caps) constraints.push('bot-allow:' + key + ':' + cap);
    }
    const prefix = 'bot-map:' + key + ':';
    const previous = base.constraints.filter(s=>s.startsWith(prefix)).map(s=>s.slice(prefix.length));
    for (const id of new Set([...previous,...sessions])) {
      if (id.startsWith('session:bot-v1:' + key + ':') && /^[0-9a-f]{64}$/.test(id.split(':')[3]) && id.split(':').length === 4) continue;
      if (!/^session:sha256:[0-9a-f]{64}$/.test(id)) throw new Error('旧交办标识无法确认，未更改权限。');
      constraints.push(prefix + id);
    }
  }
  const error = charterRulesError(base.workspace,constraints,base.prohibitions);
  if (error) throw new Error(error);
  return { ...base, constraints };
}
