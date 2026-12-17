import type { WorkbenchClient } from './api/client.ts';
import { readConversationTurn } from './conversation-history.ts';
import type { RunSummary, WorkbenchSessionRecord } from './types.ts';

export interface SearchHit {session:string; run:string; excerpt:string; source:'提问'|'回答'}
export const normalized = (text:string)=>text.normalize('NFKC').toLowerCase().trim();
export function matchingSessions(sessions:WorkbenchSessionRecord[], archived:boolean, query:string) {
  const key=normalized(query);
  return sessions.filter(row=>row.archived===archived &&
    (!key || [row.title,row.workspace??''].some(value=>normalized(value).includes(key))));
}

export function excerpt(value:string|null,query:string) {
  if (!value || !normalized(query)) return null;
  const text=value.normalize('NFKC').replace(/\s+/g,' ').trim();
  const index=text.toLowerCase().indexOf(normalized(query).replace(/\s+/g,' '));
  if (index<0) return null;
  const start=Math.max(0,index-18);
  return (start?'…':'')+text.slice(start,start+100)+(text.length>start+100?'…':'');
}

// Only search accepted text and committed answers, never tool payloads or live frames.
export async function searchPage(api:Pick<WorkbenchClient,'run'|'events'|'answer'>,
    candidates:RunSummary[],query:string,signal:AbortSignal) {
  const hits:SearchHit[]=[];
  let failed=0;
  for (const item of candidates) {
    signal.throwIfAborted();
    if (item.source!=='UserTurn') continue;
    try {
      const turn=await readConversationTurn(api,item.session,item.run,undefined,signal);
      signal.throwIfAborted();
      if(turn.summary.source!=='UserTurn') continue;
      const question=excerpt(turn.input,query);
      const match=question??excerpt(turn.answer,query);
      if(match) hits.push({session:item.session,run:item.run,excerpt:match,source:question?'提问':'回答'});
    } catch (err) {
      signal.throwIfAborted();
      if (err && typeof err==='object' && 'status' in err && [401,403,429].includes(Number(err.status))) throw err;
      failed++;
    }
  }
  return {hits,failed};
}
