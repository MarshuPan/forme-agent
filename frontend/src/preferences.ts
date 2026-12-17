import { defaultOptions, isComposer, type ComposerOptions, type Effort } from './composer.ts';
import { isRecord } from './types.ts';

export type Preferences = {
  schema_version:1;revision:number;pinned:string[];favorites:string[];
  model:string|null;effort:Effort|null;
};
export type PreferenceChange =
  | {kind:'pin'|'favorite';session:string;enabled:boolean}
  | {kind:'model';model:string|null;effort:Effort|null};
export type PreferenceCommand = {schema_version:1;command:string;revision:number;change:PreferenceChange};

function marks(value:unknown): value is string[] {
  return Array.isArray(value) && value.length<=512 && new Set(value).size===value.length &&
    value.every(item=>typeof item==='string' && !!item.trim());
}
export function parsePreferences(value:unknown): Preferences {
  if (!isRecord(value) || value.schema_version!==1 || typeof value.revision!=='number' ||
      !Number.isSafeInteger(value.revision) || value.revision<0 || !marks(value.pinned) || !marks(value.favorites))
    throw new Error('对话偏好格式无效');
  const model={...defaultOptions,model:value.model,effort:value.effort};
  if(!isComposer(model)) throw new Error('模型偏好格式无效');
  return {schema_version:1,revision:value.revision,pinned:value.pinned,favorites:value.favorites,
    model:model.model,effort:model.effort};
}

export function initialOptions(saved?:Preferences):ComposerOptions {
  return {...defaultOptions,model:saved?.model??null,effort:saved?.effort??null};
}
export function pinnedFirst<T extends {session:string}>(items:T[],pinned:string[]) {
  const rank=new Map(pinned.map((id,i)=>[id,i]));
  return items.slice().sort((a,b)=>(rank.get(a.session)??pinned.length)-(rank.get(b.session)??pinned.length));
}
