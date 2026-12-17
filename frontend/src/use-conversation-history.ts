import { useEffect, useRef, useState } from 'react';
import type { WorkbenchClient } from './api/client.ts';
import { ApiError } from './api/client.ts';
import { chronologicalTurns, readConversationTurn } from './conversation-history.ts';
import type { ConversationTurn } from './conversation-history.ts';
import { readDelay } from './events.ts';
import { followTurn } from './live-turn.ts';
import { isFinished } from './types.ts';
import type { RunSummary } from './types.ts';

/** Read-only, scoped in-memory history. At most two runs are read concurrently. */
export function useConversationHistory(api: WorkbenchClient, session: string | null, runs: RunSummary[],
  selected: string | null, active: boolean, revision: number, observed: (run: RunSummary) => void) {
  const cache = useRef({ session, turns: new Map<string, ConversationTurn>() });
  const previousRead = useRef({ session, revision, active });
  const [view, setView] = useState<{ session: string | null; turns: ConversationTurn[]; loading: boolean; error: string }>(
    { session, turns: [], loading: false, error: '' });
  const ids = JSON.stringify([...new Set([...runs.filter((run) => run.session === session && run.source === 'UserTurn').map((run) => run.run), ...(selected ? [selected] : [])])].sort());

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined, attempt = 0;
    const refreshExisting = previousRead.current.session !== session || previousRead.current.revision !== revision || !previousRead.current.active;
    previousRead.current = { session, revision, active };
    if (cache.current.session !== session) cache.current = { session, turns: new Map() };
    const stored = cache.current.turns;
    const runIds: string[] = JSON.parse(ids);
    const failed = new Set<string>();
    const publish = (loading: boolean, error = '') => {
      if (!controller.signal.aborted) setView({ session, turns: chronologicalTurns([...stored.values()].filter((turn) => runIds.includes(turn.summary.run))), loading, error });
    };
    publish(Boolean(session && active && runIds.length));
    if (!session || !active) return () => controller.abort();
    async function poll(first = false) {
      let failure: unknown;
      const pending = runIds.filter((id) => first || failed.has(id) || !stored.has(id) || !isFinished(stored.get(id)!.summary.status));
      for (let offset = 0; offset < pending.length && !controller.signal.aborted; offset += 2) {
        const batch = pending.slice(offset, offset + 2);
        const results = await Promise.allSettled(batch.map((id) => readConversationTurn(api, session!, id, first ? undefined : stored.get(id), controller.signal)));
        if (controller.signal.aborted) return;
        for (const [index, result] of results.entries()) {
          if (result.status === 'fulfilled') {
            failed.delete(batch[index]);
            stored.set(result.value.summary.run, result.value);
            observed(result.value.summary);
          } else { failed.add(batch[index]); failure = result.reason; }
        }
        // Respect throttling/authentication without continuing through the list.
        if (failure instanceof ApiError && [401, 429].includes(failure.status)) break;
      }
      if (controller.signal.aborted) return;
      publish(false, failure ? failure instanceof Error ? failure.message : '部分对话记录暂不可读。' : '');
      if (failure instanceof ApiError && failure.status === 401) return;
      if (failure || runIds.some((id) => !stored.has(id) || !isFinished(stored.get(id)!.summary.status))) {
        const generating = runIds.filter(id=>['Running','Accepted'].includes(stored.get(id)?.summary.status ?? '')).length;
        let followed = false;
        if (generating && !failure) {
          const id = pending.find(id => ['Running','Accepted'].includes(stored.get(id)?.summary.status ?? ''));
          const turn = id && stored.get(id);
          if (turn) {
            try {
              followed = await followTurn(api, turn, controller.signal, update => {
                if (controller.signal.aborted) return;
                stored.set(update.summary.run, update);
                publish(false);
              });
            } catch (problem) {
              if (controller.signal.aborted) return;
              if (problem instanceof ApiError && problem.status === 401) {
                publish(false, problem.message);
                return;
              }
              // A legacy bridge may reject the optional follow parameter.
              if (!(problem instanceof ApiError && problem.status === 400)) {
                failure = problem;
                publish(false, '实时连接中断，正在从已确认的位置恢复。');
              }
            }
          }
        }
        if (controller.signal.aborted) return;
        const delay = failure ? readDelay(failure, attempt++) : followed ? 0 : generating ? 600 * pending.length : 2500;
        if (!failure) attempt = 0;
        timer = setTimeout(() => void poll(), delay);
      }
    }
    void poll(refreshExisting);
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [api, session, ids, active, revision, observed]);
  return view.session === session ? view : { session, turns: [], loading: true, error: '' };
}
