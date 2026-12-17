import { createParser } from 'eventsource-parser';
import type { WorkbenchClient } from './api/client.ts';
import type { ConversationTurn } from './conversation-history.ts';
import { reduceEvents } from './events.ts';
import { isRecord, versioned, type BrainEvent } from './types.ts';

const stop = new Set(['RunWaiting', 'RunComplete', 'RunFailed', 'RunAborted', 'RunLimited']);

/** A subscription reads only. The regular page reader reconciles terminal state
 * and fetches the committed answer after a status change or reconnection. */
export async function followTurn(api: Pick<WorkbenchClient, 'follow'>, initial: ConversationTurn,
  signal: AbortSignal, publish: (turn: ConversationTurn) => void): Promise<boolean> {
  const { run } = initial.summary;
  if (initial.events.run !== run || initial.input === null || initial.summary.source !== 'UserTurn') return false;
  const subscription = await api.follow(run, initial.events.watermark, signal);
  if (!subscription) return false;
  let events = initial.events, preview: string | null = null;
  let closed = false, started = false;
  const parser = createParser({
    maxBufferSize: 8 * 1024 * 1024,
    onError(error) { throw error; },
    onEvent(frame) {
      if (closed) return;
      subscription.check();
      signal.throwIfAborted();
      const data: unknown = JSON.parse(frame.data);
      versioned(data);
      if (frame.event === 'forme-event') {
        if (typeof data.kind !== 'string' || typeof data.event_id !== 'string' || !isRecord(data.payload) ||
            frame.id !== run + '|' + data.stream_seq) throw new Error('事件标识无效。');
        const next = reduceEvents(events, [data as unknown as BrainEvent]);
        if (next.gap) throw new Error('实时事件不连续。');
        if (events.watermark === next.watermark) return;
        events = next;
        closed = stop.has(data.kind);
        if (closed || data.kind === 'ToolCallProposed' || data.kind === 'ActionStarted') preview = null;
      } else {
        if (data.run !== run) throw new Error('生成内容不属于当前运行。');
        if (frame.event === 'forme-preview' && (data.text === null || typeof data.text === 'string')) {
          preview = data.text;
        } else if (frame.event === 'forme-text' && typeof data.delta === 'string' && preview !== null) {
          preview += data.delta;
        } else {
          throw new Error('实时预览格式无效。');
        }
        if (preview && preview.length > 256 * 1024) throw new Error('实时预览超出上限。');
      }
      started = true;
      publish({ ...initial, events, preview });
    },
  });
  const reader = subscription.body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    while (!closed) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) {
        parser.feed(decoder.decode());
        break;
      }
      parser.feed(decoder.decode(part.value, { stream: true }));
    }
    // A partial last frame is discarded. Only committed sequence numbers resume.
    if (!started && !signal.aborted) throw new Error('实时连接未返回内容。');
    return true;
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
