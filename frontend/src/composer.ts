import { isRecord, type BrainEvent } from './types.ts';

export type Permission = 'ask' | 'delegate' | 'full';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh';
export interface ComposerModel {
  vision_binding?:string;
  schema_version: 1; profile: string; actual: string; name: string; context_window: number;
  preferred: boolean; efforts: Effort[]; fast: boolean;
}
export interface ComposerOptions {
  schema_version: 1; permission: Permission; model: string | null; effort: Effort | null; fast: boolean;
}

export const defaultOptions: ComposerOptions = {schema_version:1, permission:'ask', model:null, effort:null, fast:false};
export const effortLabels = {low:'低', medium:'中', high:'高', xhigh:'极高'};
export const permissionLabels = {ask:'请求批准',delegate:'替我批准',full:'完全访问'};

export function isComposer(value:unknown):value is ComposerOptions {
  return isRecord(value) && value.schema_version === 1 && typeof value.permission === 'string' &&
    Object.hasOwn(permissionLabels,value.permission) && typeof value.fast === 'boolean' &&
    (value.effort === null || (typeof value.effort === 'string' && Object.hasOwn(effortLabels,value.effort))) &&
    (typeof value.model === 'string' && !!value.model || value.model === null && !value.fast && value.effort === null);
}
export function selectModel(options: ComposerOptions, model:ComposerModel | null):ComposerOptions {
  return {...options,model:model?.profile ?? null,effort:null,fast:false};
}
export function supportsOptions(options:ComposerOptions,models:ComposerModel[]) {
  if (!isComposer(options)) return false;
  if (!options.model) return true;
  const model=models.find(m=>m.profile===options.model);
  return !!model && (!options.fast || model.fast) && (!options.effort || model.efforts.includes(options.effort));
}

// A window is occupied by the last invocation, not a billable sum across turns.
export function usageOf(events: BrainEvent[], models: ComposerModel[]) {
  const event = events.filter(e=>e.kind==='ModelCallFinished').at(-1);
  const payload = isRecord(event?.payload) && event.payload.ModelCallFinished;
  if (!isRecord(payload) || !isRecord(payload.usage) || typeof payload.model_profile!=='string') return null;
  const {input_tokens:input,output_tokens:output} = payload.usage;
  if (typeof input!=='number' || typeof output!=='number' || input<0 || output<0 ||
      !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || !Number.isSafeInteger(input+output) || input+output===0) return null;
  const matches=models.filter(m=>m.actual===payload.model_profile);
  const capacity=matches.length===1 && matches[0].context_window>0 ? matches[0].context_window : null;
  return {name:matches[0]?.name ?? payload.model_profile, used:input+output, capacity, input, output};
}
