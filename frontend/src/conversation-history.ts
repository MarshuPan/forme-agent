import type { WorkbenchClient } from './api/client.ts';
import { acceptedUserInput } from './conversation-view.ts';
import { emptyEvents, parseEvents, reduceEvents } from './events.ts';
import type { EventState } from './events.ts';
import { isFinished, isRecord } from './types.ts';
import type { RunSummary, WorkbenchSessionRecord } from './types.ts';

export interface ConversationTurn {
  summary: RunSummary; events: EventState; input: string | null; answer: string | null; acceptedAt: number; preview?: string | null;
}

/** A conversation owns many runs. Run IDs and per-run sequence numbers are not dates. */
export function conversationList(sessions: WorkbenchSessionRecord[], runs: RunSummary[]) {
  return sessions.filter((session) => !session.archived).map((session) => {
    const related = runs.filter((run) => run.session === session.session && run.source === 'UserTurn');
    const active = related.filter((run) => !isFinished(run.status));
    return { ...session, turns: related.length,
      activity: active.some((run) => run.status === 'Waiting') ? '等待处理' : active.length ? '处理中' : null };
  });
}

/** Timestamps order the displayed turns only; each run's facts still use stream_seq. */
export function chronologicalTurns(turns: ConversationTurn[]): ConversationTurn[] {
  return [...turns].sort((left, right) => left.acceptedAt - right.acceptedAt || left.summary.run.localeCompare(right.summary.run));
}

type Reader = Pick<WorkbenchClient, 'run' | 'events' | 'answer'>;
export async function readConversationTurn(
  api: Reader, session: string, run: string, previous?: ConversationTurn, signal?: AbortSignal,
): Promise<ConversationTurn> {
  const reuse = previous?.summary.session === session && previous.summary.run === run &&
    previous.summary.status === 'Running' && previous.input !== null;
  let summary = reuse ? previous.summary : await api.run(run, signal);
  if (summary.run !== run || summary.session !== session) throw new Error('消息不属于当前对话，已停止读取。');
  let events = previous?.summary.session === session && previous.summary.run === run ? previous.events : emptyEvents(run);
  const live = summary.source === 'UserTurn' && ['Running','Accepted'].includes(summary.status);
  const wire = await api.events(run, events.watermark, signal, live);
  const frames = wire.replaceAll('\r\n','\n').split('\n\n');
  let preview: string | null = null;
  const persisted = frames.filter(frame => {
    if (!frame.startsWith('event: forme-preview\n')) return true;
    const data: unknown = JSON.parse(frame.slice(frame.indexOf('data:')+5));
    if (!isRecord(data) || data.run !== run || data.schema_version !== 1 ||
        (data.text !== null && typeof data.text !== 'string')) throw new Error('生成内容不属于当前运行。');
    if (live) preview = data.text;
    return false;
  });
  events = reduceEvents(events, parseEvents(persisted.join('\n\n')));
  if (events.gap) events = reduceEvents(emptyEvents(run), parseEvents(await api.events(run, 0, signal)));
  const input = acceptedUserInput(events, session);
  const accepted = events.events.find((event) => event.kind === 'RunAccepted');
  if (!accepted || !Number.isSafeInteger(accepted.ts_unix_ms)) throw new Error('消息时间尚未确认，请重新读取历史。');
  if (events.watermark > summary.last_stream_seq && (!reuse || events.events.some(e=>e.stream_seq>summary.last_stream_seq &&
    ['RunWaiting','RunFailed','RunAborted','RunComplete','RunLimited'].includes(e.kind)))) {
    summary = await api.run(run,signal);
    if (summary.run !== run || summary.session !== session) throw new Error('消息不属于当前对话。');
  } else if (reuse && events.watermark > summary.last_stream_seq) {
    summary = {...summary,last_stream_seq:events.watermark};
  }
  let answer = null;
  if (summary.status === 'Complete') {
    const output = await api.answer(run, signal);
    if (output.run !== run) throw new Error('回复不属于原消息，已停止读取。');
    answer = output.answer;
  }
  if (input === null || !['Running','Accepted'].includes(summary.status)) preview = null;
  return { summary, events, input, answer, preview, acceptedAt: accepted.ts_unix_ms! };
}
