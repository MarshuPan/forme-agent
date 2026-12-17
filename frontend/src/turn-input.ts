import { isComposer, type ComposerOptions } from './composer.ts';
import { isRecord, type BrainEvent, type RunSummary } from './types.ts';

export type Adjustment = {
  schema_version: 1; command: string; session: string; run: string; after: number; text: string;
};
export type AdjustmentState = 'accepted' | 'applied' | 'expired';
export type QueuedMessage = {
  run: string; session: string; workspace: string | null; profile: string; text: string;
};

export interface QueuedDraft extends QueuedMessage {
  composer?: ComposerOptions;
  key: string; revision: number; schema_version: 1; workspace: string;
}
export function parseQueue(value: unknown, session: string): {draft: QueuedDraft | null; bound: boolean} {
  if (!isRecord(value) || value.schema_version !== 1 || typeof value.bound !== 'boolean') throw new Error('排队回执不完整。');
  const draft = value.draft;
  if (draft === null && !value.bound) return {draft:null,bound:false};
  if (!isRecord(draft) || draft.schema_version !== 1 || draft.session !== session || (draft.composer!==undefined && !isComposer(draft.composer)) ||
      typeof draft.key !== 'string' || !draft.key.startsWith('queued:') ||
      typeof draft.run !== 'string' || !draft.run || typeof draft.profile !== 'string' || !draft.profile ||
      typeof draft.text !== 'string' || !draft.text.trim() || draft.text.length > 6000 ||
      typeof draft.workspace !== 'string' || !draft.workspace || !Number.isSafeInteger(draft.revision)) {
    throw new Error('排队消息与当前会话不一致。');
  }
  return {draft:draft as unknown as QueuedDraft,bound:value.bound};
}

export function queueStatus(item: QueuedMessage, current: RunSummary | null, session: string | null,
  workspace: string | null, profile: string | undefined) {
  if (item.session !== session || item.workspace !== workspace || item.profile !== profile ||
      !current || current.session !== session || current.run !== item.run || current.source !== 'UserTurn') return 'hold';
  if (current.status === 'Complete') return 'ready';
  return ['Accepted', 'Running', 'Waiting'].includes(current.status) ? 'waiting' : 'hold';
}

export function adjustmentStatus(command: Adjustment, events: BrainEvent[]): AdjustmentState | null {
  for (let i = events.length - 1; i >= 0; --i) {
    const e = events[i];
    if (e.run_id !== command.run || e.stream_seq <= command.after || e.kind !== 'CommunicationEventReceived') continue;
    const item = isRecord(e.payload) && e.payload.CommunicationEventReceived;
    if (isRecord(item) && item.channel_adapter === 'forme:turn-input' && item.participant === command.command
        && item.scope === command.session && (item.carrier === 'applied' || item.carrier === 'accepted')) return item.carrier;
  }
  return null;
}
