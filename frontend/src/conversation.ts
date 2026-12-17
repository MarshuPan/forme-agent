import { imageReference, imageOptions, type VisionSelection } from './vision.ts';
// One in-memory command owner survives React re-renders and view navigation.
// It is discarded on sign-out. Nothing here is a persistent offline queue.
import type { ComposerOptions } from './composer.ts';
import { ApiError, newKey } from './api/client.ts';
import { conversationTitle, type AssignmentTarget } from './assignments.ts';
import type { WorkbenchClient } from './api/client.ts';
import type { ArtifactUploadReceipt, RunCommand, WorkbenchSessionRecord } from './types.ts';

type Client = Pick<WorkbenchClient, 'createWorkbenchSession' | 'createAssignment' | 'submit' | 'uploadArtifact'>;
export interface AssignmentInput { target: AssignmentTarget; title: string }
interface ScopedCommand { key: string; session: string | null; workspace: string | null; assignment?: AssignmentInput }
interface Turn extends ScopedCommand { vision?:VisionSelection; images:Map<File,string>; files:{file:File;key:string}[]; uploaded:number; composer?: ComposerOptions; input: string; profile: string; budget: string | null }
type Preflight = () => Promise<void | string | null>;
interface Upload extends ScopedCommand { file: File }

export class ConversationCommands {
  private readonly confirmedSession: (record: WorkbenchSessionRecord) => void;
  constructor(confirmedSession: (record: WorkbenchSessionRecord) => void = () => {}) { this.confirmedSession = confirmedSession; }
  private disposed = false;
  private locked = false;
  private turn: Turn | null = null;
  private upload: Upload | null = null;
  private creation: { key: string; title: string } | null = null;
  get busy() { return this.locked; }
  get pending(): 'turn' | 'upload' | null { return this.turn ? 'turn' : this.upload ? 'upload' : null; }
  get pendingSession() { return this.turn?.session ?? this.upload?.session ?? null; }
  get pendingInput() { return this.turn?.input ?? null; }
  get sendingFile() {
    const item=this.turn;
    return item && item.uploaded<item.files.length ?
      {filename:item.files[item.uploaded].file.name,current:item.uploaded+1,total:item.files.length} : null;
  }
  get pendingFilename() { return this.upload?.file.name ?? null; }
  dispose() { this.disposed = true; this.turn = null; this.upload = null; this.creation = null; }

  private async session(api: Client, item: Turn | Upload, title: string): Promise<string> {
    if (item.session) return item.session;
    this.creation ??= { key: newKey('session'), title: conversationTitle(item.assignment?.title ?? title) };
    let created: WorkbenchSessionRecord;
    try {
      if (item.assignment) {
        if (!item.workspace) throw new Error('交办缺少工作范围。');
        created = await api.createAssignment(this.creation.title, item.workspace, this.creation.key, item.assignment.target);
      } else {
        created = await api.createWorkbenchSession(this.creation.title, item.workspace, this.creation.key);
      }
    } catch (problem) {
      if (item.assignment && problem instanceof ApiError && problem.status === 409) {
        this.creation = null; this.turn = null; this.upload = null;
        throw new Error('工作区已更新，请刷新后重新交办。');
      }
      throw problem;
    }
    if (this.disposed) throw new Error('已退出当前会话，不再提交后续操作。');
    if (!created.session || (created.workspace ?? null) !== item.workspace) {
      throw new Error('会话回执的工作范围不一致，已阻止提交。请核实原命令。');
    }
    item.session = created.session;
    this.creation = null;
    this.confirmedSession(created);
    return created.session;
  }
  private requireActive() { if (this.disposed) throw new Error('已退出当前会话，不再提交后续操作。'); }

  submit(api: Client, session: string | null, input: string, profile: string, workspace: string | null = null, verify?: Preflight, assignment?: AssignmentInput, queuedKey?: string, composer?: ComposerOptions, files:File[]=[], progress?:()=>void, vision?:VisionSelection): Promise<{ run: string; session: string }> | null {
    if (this.disposed || this.locked || this.upload || (!this.turn && !input.trim())) return null;
    const fresh = !this.turn;
    if(fresh && vision && (queuedKey||!composer||composer.model!==vision.profile||vision.files.some(file=>!files.includes(file))))return null;
    this.turn ??= { vision:vision?{...vision,files:vision.files.slice()}:undefined,images:new Map(), files:files.map(file=>({file,key:newKey('artifact')})), uploaded:0, composer: structuredClone(composer), key: queuedKey ?? newKey('command'), session, input, profile, workspace, budget: null, assignment: structuredClone(assignment) };
    this.locked = true;
    const item = this.turn;
    return (async () => {
      if (fresh && verify) {
        try { item.budget = (await verify()) ?? null; this.requireActive(); }
        catch (error) { this.turn = null; throw error; }
      }
      const activeSession = await this.session(api, item, item.input);
      this.requireActive();
      while(item.uploaded<item.files.length) {
        const {file,key}=item.files[item.uploaded];
        const receipt=await api.uploadArtifact(activeSession,item.workspace,file,key);
        if(item.vision?.files.includes(file))item.images.set(file,await imageReference(file,receipt,activeSession));
        this.requireActive();
        item.uploaded++;
        progress?.();
      }
      const settings=item.vision?imageOptions(item.composer!,item.vision,item.vision.files.map(file=>item.images.get(file)!)):item.composer;
      const command: RunCommand = { schema_version: 1, source: 'UserTurn', session: activeSession,
        input: item.input, agent_profile: item.profile, budget: item.budget, idempotency_key: item.key, ...(settings && {composer:settings}) };
      let run: string;
      try { run = await api.submit(command); }
      catch (error) {
        if (error instanceof ApiError && error.status === 409 && (error.code === 'AssignmentRestricted' || (item.key.startsWith('queued:') && ['QueueChanged','Conflict'].includes(error.code)))) this.turn = null;
        throw error;
      }
      this.turn = null;
      return { run, session: activeSession };
    })().finally(() => { this.locked = false; });
  }

  uploadFile(api: Client, session: string | null, file?: File, workspace: string | null = null, verify?: Preflight, assignment?: AssignmentInput): Promise<{ artifact: ArtifactUploadReceipt; session: string }> | null {
    if (this.disposed || this.locked || this.turn || (!this.upload && !file)) return null;
    const fresh = !this.upload;
    this.upload ??= { key: newKey('artifact'), session, file: file!, workspace, assignment: structuredClone(assignment) };
    this.locked = true;
    const item = this.upload;
    return (async () => {
      if (fresh && verify) {
        try { await verify(); this.requireActive(); }
        catch (error) { this.upload = null; throw error; }
      }
      const activeSession = await this.session(api, item, item.file.name);
      this.requireActive();
      const artifact = await api.uploadArtifact(activeSession, item.workspace, item.file, item.key);
      this.upload = null;
      return { artifact, session: activeSession };
    })().finally(() => { this.locked = false; });
  }
}
