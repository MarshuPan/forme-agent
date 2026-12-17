import { isRecord } from './types.ts';
import type { RunSummary, WorkbenchSessionRecord } from './types.ts';

export interface AssignmentTarget {
  schema_version: 1; id: string; revision: number; bot: string | null; project: string | null;
}
export interface Assignment {
  schema_version: 1; session: string; workspace: string; target: AssignmentTarget; submitted: boolean; run: string | null;
}
export interface AssignmentView {
  item: Assignment; session: WorkbenchSessionRecord; state: string;
  run: RunSummary | null; active: boolean; waiting: boolean;
}

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && !/\p{Cc}/u.test(value);
}
export function parseAssignments(value: unknown): Assignment[] {
  const bad = new Error('交办目录无法校验，请重新读取。');
  if (!isRecord(value) || value.schema_version !== 1 || !Array.isArray(value.assignments)) throw bad;
  const seen = new Set<string>();
  for (const item of value.assignments) {
    if (!isRecord(item) || item.schema_version !== 1 || !present(item.session) || seen.has(item.session) ||
        !present(item.workspace) || typeof item.submitted !== 'boolean' ||
        (item.run !== null && (!item.submitted || !present(item.run)))) throw bad;
    const t = item.target;
    if (!isRecord(t) || t.schema_version !== 1 || !present(t.id) || !/^[a-zA-Z0-9-]{1,80}$/.test(t.id) ||
        typeof t.revision !== 'number' || !Number.isSafeInteger(t.revision) || t.revision < 1 ||
        (t.bot !== null && !present(t.bot)) || (t.project !== null && !present(t.project))) throw bad;
    seen.add(item.session);
  }
  return value.assignments;
}

const states: Record<RunSummary['status'], string> = {
  Accepted: '已接收', Running: '运行中', Waiting: '待处理', Complete: '运行完成',
  Failed: '运行失败', Aborted: '已停止', Limited: '达到运行边界',
};
export function assignmentViews(items: Assignment[], sessions: WorkbenchSessionRecord[], runs: RunSummary[]): AssignmentView[] {
  const history = new Map(sessions.map((session) => [session.session, session]));
  const byRun = new Map(runs.map((run) => [run.run, run]));
  return items.flatMap((item) => {
    const session = history.get(item.session);
    if (!session || session.workspace !== item.workspace) return [];
    const candidate = item.run && byRun.get(item.run);
    const run = candidate && candidate.source === 'UserTurn' && candidate.workspace === item.workspace &&
      candidate.session === item.session && Object.hasOwn(states, candidate.status) ? candidate : null;
    const state = run ? states[run.status] : !item.submitted ? '尚未发送' : !item.run ? '提交待核实' : '状态待核实';
    return [{ item, session, state, run, active: run?.status === 'Accepted' || run?.status === 'Running', waiting: run?.status === 'Waiting' }];
  });
}

// SQLite-backed product titles are single-line, at most 200 UTF-8 bytes.
export function conversationTitle(input: string) {
  const encoder = new TextEncoder();
  let title = '', bytes = 0;
  for (const ch of Array.from(input.replace(/[\p{Cc}\s]+/gu, ' ').trim()).slice(0, 64)) {
    bytes += encoder.encode(ch).length;
    if (bytes > 200) break;
    title += ch;
  }
  return title.trim() || '新对话';
}
