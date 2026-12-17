import { isRecord, type RunSummary } from './types.ts';

export type Excerpt = {
  schema_version: 1; command: string; run: string; workspace: string; session: string; answer_digest: string; excerpt: string;
};

async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return 'sha256:' + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export async function prepareExcerpt(run: RunSummary, answer: string, excerpt: string): Promise<Excerpt> {
  if (!run.workspace || !run.session || !run.run || run.status !== 'Complete' || !['UserTurn','Schedule'].includes(run.source)
      || !excerpt.trim() || !answer.includes(excerpt) || new TextEncoder().encode(excerpt).length > 1200) {
    throw new Error('请选择同一份已结束报告中的连续原文，最多 1,200 字节。');
  }
  const answer_digest = await digest(answer);
  const command = 'excerpt:' + await digest(JSON.stringify([run.run,run.session,run.workspace,answer_digest,excerpt]));
  return { schema_version:1, command, run:run.run, session:run.session, workspace:run.workspace, answer_digest, excerpt };
}

export function parseExcerpt(value: unknown, command: Excerpt) {
  if (isRecord(value) && value.schema_version === 1 && value.command === command.command && value.status === 'Confirmed'
      && typeof value.binding === 'string' && /^sha256:[0-9a-f]{64}$/.test(value.binding)
      && typeof value.candidate === 'string' && /^report-candidate:sha256:[0-9a-f]{64}$/.test(value.candidate)
      && value.event === 'report-excerpt:' + value.candidate.slice('report-candidate:'.length) + ':receipt') {
    return value.candidate;
  }
  throw new Error('候选回执与摘录不符，请核实原提交。');
}
