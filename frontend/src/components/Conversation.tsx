import type { VisionSelection } from '../vision.ts';
import { DraftAttachments } from './DraftAttachments.tsx';
import { DraftInput } from './DraftInput.tsx';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, newKey } from '../api/client.ts';
import type { WorkbenchClient } from '../api/client.ts';
import { emptyEvents, readDelay } from '../events.ts';
import { isFinished } from '../types.ts';
import type { PendingApproval, RunPendingView, RunSummary, RuntimeView, WorkbenchSessionRecord } from '../types.ts';
import { Approval } from './Approval.tsx';
import { addDraftFiles, quotedDraft } from '../draft-files.ts';
import { ComposerBar } from './ComposerBar.tsx';
import { initialOptions } from '../preferences.ts';
import type { PreferenceControls } from '../use-preferences.ts';
import { supportsOptions, type ComposerOptions } from '../composer.ts';
import { ConversationCommands } from '../conversation.ts';
import { orderedWorkspaceOptions } from '../conversation-view.ts';
import { SessionArtifacts } from './SessionArtifacts.tsx';
import { ToolArtifacts } from './ToolArtifacts.tsx';
import { RunPendingControls } from './RunPendingControls.tsx';
import { TurnFlow, CopyText } from './TurnFlow.tsx';
import '../styles/turn-flow.css';
import { SessionActions } from './SessionActions.tsx';
import { adjustmentStatus, queueStatus, type Adjustment, type AdjustmentState, type QueuedDraft } from '../turn-input.ts';
import { CornerDownLeft, ListPlus, X, RotateCcw, ArrowDown, ArrowUp, Layers3, MessagesSquare, Plus, Pencil, Quote, RotateCw, Square, SquarePen } from 'lucide-react';
import { assignmentBudget, verifyDraft, type GoalDraft } from '../goal-workspaces.ts';
import { PlanPreview } from './GoalEditor.tsx';
import { useConversationHistory } from '../use-conversation-history.ts';

import type { Assignment } from '../assignments.ts';

interface Props {
  preferences:PreferenceControls;
  jump:{session:string;run:string}|null;
  assignment?: Assignment;
  seed: GoalDraft | null; compact: boolean; workspaces: () => void; reviewPlan: (value: string) => void;
  active: boolean; api: WorkbenchClient; runtime: RuntimeView | null; runs: RunSummary[];
  sessions: WorkbenchSessionRecord[]; selected: string | null; select: (run: string | null) => void;
  session: string | null; setSession: (session: string | null) => void; newConversation: () => void; draftRevision: number;
  rememberSession: (session: WorkbenchSessionRecord) => void;
  refresh: () => Promise<void>; refreshSessions: () => Promise<void>;
  observed: (run: RunSummary) => void;
  workspaceRevision: number;
  onPendingChange: (pending: boolean) => void;
}

type WorkspaceChange = { session: string; expectedUpdatedAt: number; workspace: string | null; key: string };

export function Conversation({ preferences, jump, assignment, seed, compact, workspaces, reviewPlan, active, api, runtime, runs, sessions, selected, select, session, setSession, rememberSession, newConversation, draftRevision, refresh, refreshSessions, observed, workspaceRevision, onPendingChange }: Props) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftKey = session ?? `draft:${draftRevision}`;
  const [attachments,setAttachments]=useState<Record<string,File[]>>({});
  useEffect(()=>{
    // An unsaved draft has no sidebar entry to return to after navigation.
    if (session) return;
    return ()=>setAttachments(previous=>{
      if (!(draftKey in previous)) return previous;
      const next={...previous};delete next[draftKey];return next;
    });
  },[session,draftKey]);
  const files=attachments[draftKey]??[];
  const [dragging,setDragging]=useState(false);
  const updateFiles=(value:File[])=>setAttachments(before=>({...before,[draftKey]:value}));
  const [choices,setChoices]=useState<Record<string,ComposerOptions>>({});
  const options=choices[draftKey]??initialOptions(preferences.view);
  const loadingDefaults=!choices[draftKey]&&!preferences.view&&!preferences.error;
  const setOptions=(value:ComposerOptions,key=draftKey)=>setChoices(current=>({...current,[key]:value}));
  const models=runtime?.composer_models??[];
  const available=runtime?.composer_models!==undefined;
  const [consent,storeConsent]=useState<{key:string;selection:VisionSelection}|null>(null);
  const vision=consent?.key===draftKey?consent.selection:undefined;
  const model=models.find(m=>options.model?m.profile===options.model:m.preferred);
  const staleImage=!!vision&&(vision.binding!==model?.vision_binding||vision.profile!==options.model);
  const invalidOptions=staleImage||available && !supportsOptions(options,models);
  useEffect(()=>{storeConsent(null);},[draftKey]);
  function chooseImages(next:File[]){
    if(!next.length||!model?.vision_binding){storeConsent(null);return;}
    setOptions({...options,model:model.profile});
    storeConsent({key:draftKey,selection:{binding:model.vision_binding,profile:model.profile,files:next}});
  }
  const draft = drafts[draftKey] ?? (session || seed?.target ? '' : seed?.text ?? '');
  const [context, setContext] = useState('');
  const [scope, setScope] = useState<string | null>(null);
  const [dispatched, setDispatched] = useState(false);
  useEffect(() => {
    setScope(null); setDispatched(false); setContext(seed?.target ? seed.text : '');
    if (!seed) return;
    const field = document.getElementById('message') as HTMLTextAreaElement | null;
    field?.focus(); field?.setSelectionRange(field.value.length, field.value.length);
  }, [seed, draftRevision]);
  const setDraft = (value: string) => setDrafts((current) => ({ ...current, [draftKey]: value }));
  const [sessionTitle, setSessionTitle] = useState('新对话');
  const [commands] = useState(() => new ConversationCommands(rememberSession));
  const [, redraw] = useState(0);
  const pending = commands.pending, busy = commands.busy;
  const [workspaceOptions, setWorkspaceOptions] = useState<string[]>([]);
  const [workspaceOptionsError, setWorkspaceOptionsError] = useState('');
  const [workspaceChange, setWorkspaceChange] = useState<WorkspaceChange | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [sessionActionsLocked, setSessionActionsLocked] = useState(false);
  const [queueBusy, setQueueBusy] = useState(false);
  const commandLocked = queueBusy || pending !== null || busy || workspaceBusy || workspaceChange !== null;
  const locked = commandLocked || sessionActionsLocked;
  const [artifactRevision, setArtifactRevision] = useState(0);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [pendingView, setPendingView] = useState<RunPendingView | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [savedQueue, setSavedQueue] = useState<{session:string;draft:QueuedDraft|null;bound:boolean}|null>(null);
  const queue = savedQueue?.session === session ? savedQueue?.draft ?? null : null;
  const [queueRevision, reloadQueue] = useState(0);
  const queueLoading = session !== null && savedQueue?.session !== session;
  const dispatching = useRef<string | null>(null);
  useEffect(() => {
    if (!session || !active) return;
    let current = true;
    setSavedQueue(null);
    void api.queuedTurn(session).then(result => {
      if (current) setSavedQueue({session,...result});
    }).catch(() => {
      if (current) setError('排队状态未确认，请重新读取。');
    });
    return () => { current = false; };
  }, [api, session, active, revision, queueRevision]);
  const [change, setChange] = useState<{request:Adjustment; state:AdjustmentState|'sending'|'unknown'|'rejected'} | null>(null);
  const cancelOperations = useRef(new Map<string, string>());
  const alive = useRef(true);
  const history = useConversationHistory(api, session, runs, selected, active, revision, observed);
  const turn = history.turns.find((item) => item.summary.run === selected);
  const summary = turn?.summary ?? null;
  const events = turn?.events ?? emptyEvents('');
  const [visibleTurns, setVisibleTurns] = useState(40);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const messages = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away,setAway] = useState(false);
  const [sent,remember] = useState<{session:string;run:string;message:string}|null>(null);
  const running = summary && ['Accepted','Running'].includes(summary.status);
  const confirming = sent?.session===session && !history.turns.some(t=>t.summary.run===sent.run);
  function bottom() {
    follow.current=true;setAway(false);
    if(messages.current) messages.current.scrollTop=messages.current.scrollHeight;
  }
  useEffect(()=>{bottom();},[session,draftRevision]);
  useEffect(() => {
    const box = messages.current;
    if (!active || !box || typeof ResizeObserver === 'undefined') return;
    const viewport = new ResizeObserver(() => {
      if (follow.current) box.scrollTop = box.scrollHeight;
    });
    viewport.observe(box);
    return () => viewport.disconnect();
  }, [active]);
  useEffect(()=>{if (active && follow.current) bottom();},[active,history.turns,pending,confirming]);

  const jumped=useRef<Props['jump']>(null);
  useEffect(()=>{
    if (!jump || jump.session!==session || jumped.current===jump || history.loading || !active) return;
    const index=history.turns.findIndex(t=>t.summary.run===jump.run);
    if(index<0) return;
    if (history.turns.length-index>visibleTurns) {setVisibleTurns(history.turns.length-index);return;}
    const node=Array.from(messages.current?.querySelectorAll<HTMLElement>('[data-run]')??[]).find(n=>n.dataset.run===jump.run);
    if(!node)return;
    jumped.current=jump;follow.current=false;
    node.scrollIntoView({block:'center'});node.focus({preventScroll:true});
  },[jump,session,history,visibleTurns,active]);

  useEffect(() => { alive.current = true; return () => { alive.current = false; commands.dispose(); }; }, [commands]);
  useEffect(() => { onPendingChange(locked); }, [locked, onPendingChange]);
  useEffect(() => { setVisibleTurns(40); setDetailsOpen(false); setError(''); }, [session, draftRevision]);
  useEffect(() => {
    if (!selected && !history.loading && history.turns.length) select(history.turns.at(-1)!.summary.run);
  }, [selected, history.loading, history.turns, select]);

  useEffect(() => {
    // An unsaved draft must survive history refreshes and another tab's writes.
    const current = sessions.find((item) => item.session === session);
    setSessionTitle(current?.title ?? '新对话');
  }, [sessions, session]);

  useEffect(() => {
    let active = true;
    if (!runtime) {
      setWorkspaceOptions([]);
      setWorkspaceOptionsError('');
      return () => { active = false; };
    }
    setWorkspaceOptions([runtime.workspace]);
    setWorkspaceOptionsError('');
    void api.projectStatus().then((snapshot) => {
      if (!active) return;
      setWorkspaceOptions(orderedWorkspaceOptions(runtime.workspace, snapshot.workspaces));
    }).catch(() => {
      if (active) setWorkspaceOptionsError('项目工作空间暂不可读；当前只提供默认工作空间。');
    });
    return () => { active = false; };
  }, [api, runtime, workspaceRevision]);

  useEffect(() => {
    setApprovals([]); setPendingView(null);
    if (!selected || !session || !active) return;
    let closed = false, timer: ReturnType<typeof setTimeout> | undefined, attempt = 0;
    async function poll() {
      try {
        const [waiting, pendingState] = await Promise.all([api.approvals(session!), api.runPending(selected!)]);
        if (closed) return;
        if (pendingState.run !== selected || waiting.some((item) => item.session !== session)) throw new Error('任务控制状态的会话绑定不一致。');
        attempt = 0; setApprovals(waiting.filter((item) => item.run === selected)); setPendingView(pendingState);
        if (!summary || !isFinished(summary.status)) timer = setTimeout(() => void poll(), 5000);
      } catch (problem) {
        if (closed) return;
        setError(problem instanceof Error ? problem.message : '暂时无法读取运行状态。');
        if (problem instanceof ApiError && problem.status === 401) return;
        timer = setTimeout(() => void poll(), readDelay(problem, attempt++));
      }
    }
    void poll();
    return () => { closed = true; if (timer) clearTimeout(timer); };
  }, [api, session, selected, active, revision, summary?.status]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    await sendTurn();
  }
  async function sendTurn(queued?: QueuedDraft) {
    if (queueBusy || !runtime || currentSession?.archived || sessionActionsLocked || workspaceBusy || workspaceChange !== null) return;
    if (!pending && !queued && (invalidOptions||loadingDefaults)) return;
    const message = queued?.text ?? (bound && seed.target ? context + draft : draft);
    if (!pending && (running || confirming || (!queued && !draft.trim()) || !message.trim() || message.length > 6000 || (!queued && (queue !== null || queueLoading)))) return;
    const submitted = commands.pendingInput ?? message;
    const request = commands.submit(api, savedSession(), message, runtime.agent_profile, activeScope, preflight, association, queued?.key, queued?queued.composer:available?options:undefined,queued?[]:files,commandState,queued?undefined:vision);
    if (!request) return;
    commandState(); setError('');
    try {
      const result = await request;
      if (!alive.current) return;
      remember({...result,message:submitted}); bottom();
      if (!session) setOptions(options,result.session);
      setDispatched(true); setSession(result.session);
      if (queued || queue) setSavedQueue({session:result.session,draft:null,bound:false});
      else {
        setDraft('');
        if(files.length) {storeConsent(null);updateFiles([]);setArtifactRevision(v=>v+1);}
      }
      select(result.run);
      try { await Promise.all([refresh(), refreshSessions()]); }
      catch { if (alive.current) setError('消息已提交，列表暂未刷新。可以在当前对话继续交流。'); }
    } catch (problem) {
      if (alive.current) {
        if (queued && !commands.pending) reloadQueue(v=>v+1);
        setError(problem instanceof Error ? problem.message : '提交结果尚未确认。');
      }
    }
    finally { if (alive.current) commandState(); }
  }
  // The confirmed session survives a failed or late list refresh.
  function savedSession() { return session; }
  function commandState() { redraw((value) => value + 1); }
  function stage(values:FileList|File[]) {
    if (locked || !runtime || currentSession?.archived || running || queue || queueLoading) return;
    const result=addDraftFiles(files,Array.from(values));
    updateFiles(result.files);setError(result.error);
  }
  function reuse(text:string,quote=false) {
    const limit=6000-(bound&&seed.target?context.length:0);
    if(!quote && draft.trim() && draft!==text) {
      setError('草稿已有内容，请先发送或清空再编辑原消息。');return;
    }
    const value=quote?quotedDraft(text,draft,limit):text;
    if(value===null||value.length>limit){setError('内容超过本轮输入上限，请选中需要引用的片段。');return;}
    setDraft(value);setError('');
    requestAnimationFrame(()=>{
      const field=document.getElementById('message') as HTMLTextAreaElement|null;
      field?.focus();field?.setSelectionRange(value.length,value.length);
    });
  }
  async function sessionUpdated(updated: WorkbenchSessionRecord) {
    rememberSession(updated);
    if (updated.archived) {
      newConversation();
    } else setSessionTitle(updated.title);
    try { await refreshSessions(); }
    catch { setError('会话更改已确认，但列表刷新失败；重新读取后再进行下一项操作。'); }
  }
  async function persistWorkspaceChange(command: WorkspaceChange) {
    setWorkspaceBusy(true); setError('');
    try {
      await api.updateWorkbenchSession(command.session, command.expectedUpdatedAt, {
        operation: 'associate_workspace', workspace: command.workspace,
      }, command.key);
      setWorkspaceChange((current) => current?.key === command.key ? null : current);
      await refreshSessions();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '工作空间关联结果尚未确认。');
      if (problem instanceof ApiError && problem.status >= 400 && problem.status < 500) {
        setWorkspaceChange((current) => current?.key === command.key ? null : current);
        void refreshSessions();
      }
    } finally { setWorkspaceBusy(false); }
  }
  function associateWorkspace(value: string) {
    const current = sessions.find((item) => item.session === session);
    if (!current || locked) return;
    const workspace = value || null;
    if (current.workspace === workspace) return;
    const command = {
      session: current.session,
      expectedUpdatedAt: current.updated_at,
      workspace,
      key: newKey('session-workspace'),
    };
    setWorkspaceChange(command);
    void persistWorkspaceChange(command);
  }
  function verifyWorkspaceChange() {
    if (workspaceChange && !workspaceBusy) void persistWorkspaceChange(workspaceChange);
  }
  async function cancel() {
    if (!selected) return;
    const operation = cancelOperations.current.get(selected) ?? newKey('cancel');
    cancelOperations.current.set(selected, operation);
    try { await api.cancel(selected, operation); setRevision((v) => v + 1); }
    catch (problem) { setError(problem instanceof Error ? problem.message : '停止请求尚未确认。'); }
  }
  const currentSession = sessions.find((item) => item.session === session) ?? null;
  const bound = seed && !dispatched;
  const association = bound && seed.target ? { target: seed.target, title: draft.trim() || seed.label } : undefined;
  const activeScope = session ? currentSession?.workspace ?? null : seed?.workspace ?? scope;
  const preflight = bound ? async () => {
    if (!runtime || seed.workspace !== activeScope) throw new Error('会话工作范围已变化，请重新交办。');
    return verifyDraft(api, runtime.workspace, seed);
  } : assignment ? async () => {
    if (assignment.session !== session || assignment.workspace !== activeScope) throw new Error('交办会话范围已变化，请重新读取。');
    const goal = (await api.goals()).find((goal) => goal.id === assignment.target.id);
    return assignmentBudget(goal, activeScope, assignment.target);
  } : undefined;
  const currentChange = change && change.request.run === summary?.run && change.request.session === session ? change : null;
  const receipt = currentChange && adjustmentStatus(currentChange.request, events.events);
  const changeState = currentChange && (receipt === 'applied' ? receipt :
    currentChange.state === 'applied' ? 'applied' :
    (receipt ?? currentChange.state) === 'accepted' && summary && (isFinished(summary.status) || summary.status === 'Waiting')
      ? 'expired' : receipt ?? currentChange.state);
  const changing = changeState === 'sending' || changeState === 'unknown' || changeState === 'accepted';
  const canSend = !locked && !confirming && !!currentSession && !currentSession.archived && !!runtime && !bound;
  const canGuide = running && summary.source === 'UserTurn' && summary.session === session && canSend;
  const checkingQueue = queue && (!summary || !currentSession || !runtime || history.loading);
  const queuedState = queue && (currentSession?.updated_at !== queue.revision || (queue.composer && (!available || !supportsOptions(queue.composer,models))) ? 'hold' :
    queueStatus(queue,summary,session,activeScope ?? runtime?.workspace ?? null,runtime?.agent_profile));
  useEffect(() => {
    if (!queue || checkingQueue || queuedState !== 'ready' || !active || !canSend || savedQueue?.bound ||
        dispatching.current === queue.key || changing) return;
    dispatching.current = queue.key;
    void sendTurn(queue);
  });
  async function enqueue() {
    if (files.length || !canGuide || loadingDefaults || invalidOptions || !session || !runtime || !currentSession || !draft.trim() || queue || queueLoading || changing) return;
    const item: QueuedDraft = {schema_version:1, key:newKey('queued'),run:summary.run,session,
      workspace:activeScope ?? runtime.workspace,revision:currentSession.updated_at,profile:runtime.agent_profile,text:draft,...(available&&{composer:options})};
    setQueueBusy(true);
    try {
      await api.storeQueuedTurn(item);
      if (!alive.current) return;
      setSavedQueue({session,draft:item,bound:false});
      setDraft('');
    } catch {
      setError('排队尚未确认，已保留草稿并重新读取。');
      reloadQueue(v=>v+1);
    } finally { setQueueBusy(false); }
  }
  async function withdraw() {
    if (!queue || !session || locked || savedQueue?.bound) return;
    setQueueBusy(true);
    try {
      await api.storeQueuedTurn(queue,true);
      setSavedQueue({session,draft:null,bound:false});
      setDraft([draft,queue.text].filter(Boolean).join('\n'));
    } catch {
      setError('撤回尚未确认，请核实排队状态。');
      reloadQueue(v=>v+1);
    } finally { setQueueBusy(false); }
  }
  async function adjust(original?: Adjustment) {
    if (!original && (files.length || !canGuide || changing || !draft.trim() || !events.watermark || events.gap)) return;
    if (!session || !summary || summary.session !== session) return;
    const request: Adjustment = original ?? {schema_version:1, run:summary.run, session, command:newKey('adjust'), after:events.watermark, text:draft};
    setChange({request, state:'sending'});
    if (!original) setDraft('');
    try {
      const state = await api.adjustTurn(request);
      if (alive.current) setChange(value => value?.request === request ? {request, state} : value);
    } catch (error) {
      const rejected = error instanceof ApiError && [400, 401, 403, 404, 409, 422].includes(error.status);
      if (alive.current) setChange(value => value?.request === request ? {request, state:rejected ? 'rejected' : 'unknown'} : value);
    }
  }
  const canAttach = !!runtime && !locked && !currentSession?.archived && !running && !queue && !queueLoading;
  const canReuse = !locked && !currentSession?.archived && !confirming;
  function quoteFrom(value:string,container:HTMLElement|null) {
    const selection=window.getSelection();
    const selected=selection && selection.rangeCount && container?.contains(selection.anchorNode) && container.contains(selection.focusNode)
      ?selection.toString().trim():'';
    reuse(selected||value,true);
  }
  const selectableWorkspaces = [...new Set([...workspaceOptions, ...(activeScope ? [activeScope] : [])])];
  return <section className="conversation" aria-labelledby="conversation-title">
    <header className="view-header brain-header"><h1 id="conversation-title"><MessagesSquare /><span title={compact || !session ? '主脑' : sessionTitle}>{compact || !session ? '主脑' : sessionTitle}</span></h1>
      {compact ? <button className="tool" title="新对话" aria-label="新对话" disabled={locked} onClick={newConversation}><SquarePen /></button> :
        <button className="secondary-button" onClick={workspaces}><Layers3 />工作区</button>}</header>
    {assignment && <div className="assignment-context"><MessagesSquare size={15} />
      {[assignment.target.bot ?? '主脑', assignment.target.project, '版本 ' + assignment.target.revision].filter(Boolean).join(' · ')}</div>}
    {currentSession && <SessionActions key={currentSession.session} api={api} session={currentSession} locked={commandLocked} lock={setSessionActionsLocked} refresh={refreshSessions} confirmed={sessionUpdated} />}
    {(currentSession || !session) && <div className="session-context-row"><label className="session-context-control"><select title="运行范围" aria-label="后续运行工作空间" value={activeScope ?? ''} disabled={locked || Boolean(assignment) || Boolean(bound) || workspaceOptions.length === 0} onChange={(event) => session ? associateWorkspace(event.target.value) : setScope(event.target.value || null)}><option value="">默认范围{runtime ? `（${runtime.workspace}）` : ''}</option>{selectableWorkspaces.map((workspace) => <option key={workspace} value={workspace}>{workspace === runtime?.workspace ? `${workspace}（默认）` : workspace}</option>)}</select></label>{workspaceChange?.session === session && <button className="secondary-button" disabled={workspaceBusy} onClick={verifyWorkspaceChange}>{workspaceBusy ? '正在核实…' : '核实原关联'}</button>}{workspaceOptionsError && <span className="muted small" role="status">{workspaceOptionsError}</span>}</div>}
    {!runtime && <p className="notice" role="status">主脑暂不可用。可以在设置中查看连接状态。</p>}
    {currentSession?.archived && <p className="notice" role="status">当前对话已归档，恢复后可继续发送。</p>}
    {(error || history.error) && <p role="alert" className="form-error">{error || history.error}<button className="secondary-button" onClick={() => setRevision((value) => value + 1)}>重新读取</button></p>}
    <div className={`conversation-layout ${detailsOpen ? '' : 'without-details'}`}><div className="conversation-main">
      <div className="messages" ref={messages} aria-live="polite" aria-relevant="additions text"
        onScroll={e=>{const box=e.currentTarget;follow.current=box.scrollHeight-box.clientHeight-box.scrollTop<48;setAway(!follow.current);}}>
        {history.loading && !history.turns.length && !confirming && <p role="status" className="muted">正在读取对话…</p>}
        {bound && seed.target ? <section className="draft-context">
          <div className="goal-bar"><h2>交办草稿</h2><button className="tool" aria-label="编辑交办内容" title="编辑交办内容" disabled={locked}
            onClick={() => document.getElementById('assignment-context')?.focus()}><SquarePen /></button></div>
          <textarea id="assignment-context" aria-label="交办上下文" disabled={locked} value={context}
            onChange={(event) => setContext(event.target.value)} maxLength={5600} />
        </section> : !pending && !confirming && !history.loading && !history.turns.length && !selected && <div className="empty-state brain-empty"><MessagesSquare size={29} /><h2>{seed?.label ?? '今天想推进什么？'}</h2></div>}
        {history.turns.length > visibleTurns && <button className="secondary-button" onClick={() => setVisibleTurns((count) => count + 40)}>查看更早的消息</button>}
        {history.turns.slice(-visibleTurns).map((item) => <section className="conversation-turn" tabIndex={-1} key={item.summary.run} data-run={item.summary.run} aria-label="对话消息">
          {item.input !== null && <><article className="answer user-message" aria-label="你"><div className="message-text">{item.input}</div></article>
            <div className="turn-actions user-actions">
              <CopyText value={item.input} label="复制提问"/>
              <button type="button" className="tool" title="编辑后重发" aria-label="编辑后重发" disabled={!canReuse} onClick={()=>reuse(item.input!)}><Pencil/></button>
              <button type="button" className="tool" title="引用提问" aria-label="引用提问" disabled={!canReuse} onClick={e=>quoteFrom(item.input!,e.currentTarget.parentElement?.previousElementSibling as HTMLElement)}><Quote/></button>
            </div></>}
          <article className="answer" aria-label="forme">
            <TurnFlow turn={item} plan={seed?.plan && item.answer ? <PlanPreview answer={item.answer} /> : undefined}/>
            {seed && !seed.target && item.answer && item.summary.workspace === seed.workspace && <button className="secondary-button" onClick={() => reviewPlan(item.answer!)}>送到工作区审阅</button>}
            <div className="turn-actions">{item.answer&&<><CopyText value={item.answer} label="复制回答"/>
              <button type="button" className="tool" title="引用回答" aria-label="引用回答" disabled={!canReuse} onClick={e=>quoteFrom(item.answer!,e.currentTarget.closest('article'))}><Quote/></button></>}
              {item.input && isFinished(item.summary.status) && <button type="button" className="tool" title="重新提问，发送前可修改" aria-label="重新提问" disabled={!canReuse} onClick={()=>reuse(item.input!)}><RotateCw/></button>}
              <button className="turn-details-button" disabled={locked} aria-expanded={detailsOpen && selected === item.summary.run} onClick={() => { select(item.summary.run); setDetailsOpen(!(detailsOpen && selected===item.summary.run)); }}>{['Complete','Aborted','Running','Accepted'].includes(item.summary.status)?'详情':statusLabel(item.summary.status)+' · 详情'}</button>
            </div>
          </article>
          {item.summary.run === selected && <>{approvals.map((approval) => <Approval key={approval.approval_id} api={api} item={approval} changed={() => { setRevision((v) => v + 1); void refresh(); }} />)}<RunPendingControls api={api} view={pendingView} changed={() => { setRevision((v) => v + 1); void refresh(); }} /></>}
        </section>)}
        {(pending==='turn'||confirming)&&<section className="conversation-turn"><article className="answer user-message">
          <div className="message-text">{commands.pendingInput??sent?.message}</div></article>
          <div className="reply-state">{error?'等待核实':confirming?'正在处理':'正在发送'}</div></section>}
      </div>
      {away&&<button className="tool to-latest" title="回到最新消息" aria-label="回到最新消息" onClick={bottom}><ArrowDown/></button>}
      {active && detailsOpen && <ToolArtifacts api={api} session={summary?.session ?? null} run={summary?.run === selected ? selected : null} revision={events.events.filter((event) => ['ActionCompleted', 'ActionOutcomeUnknown', 'ActionFailed', 'ActionCancelled'].includes(event.kind)).length} />}
      <SessionArtifacts key={session??draftKey} compact api={api} session={savedSession()} revision={artifactRevision} />
      <form className={'composer'+(dragging?' drag-active':'')} onSubmit={submit}
        onDragOver={event=>{if(event.dataTransfer.types.includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=canAttach?'copy':'none';setDragging(canAttach);}}}
        onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setDragging(false);}}
        onDrop={event=>{event.preventDefault();setDragging(false);if(canAttach)stage(event.dataTransfer.files);}}
        onPaste={event=>{if(event.clipboardData.files.length){event.preventDefault();if(canAttach)stage(event.clipboardData.files);}}}>
        {files.length>0 && <DraftAttachments key={'files:'+draftKey} files={files} locked={!canAttach||!active}
          model={model} selected={vision?.files??[]} select={chooseImages}
          remove={file=>{if(vision?.files.includes(file))chooseImages(vision.files.filter(f=>f!==file));updateFiles(files.filter(f=>f!==file));}} add={file=>stage([file])}/>}
        {commands.sendingFile&&<span className="compose-note" role="status">{busy?'正在上传':'待核实'} {commands.sendingFile.current}/{commands.sendingFile.total} · {commands.sendingFile.filename}</span>}
        {queue && queue.session === session && pending !== 'turn' && <div className="pending-input" role="status">
          <ListPlus size={15}/><strong>{checkingQueue ? '正在核对' : savedQueue?.bound ? '待核实' : queuedState==='hold' || dispatching.current===queue.key ? '暂停发送' : '下一轮'}</strong>
          <span title={queue.text}>{queue.text}</span>
          {savedQueue?.bound ? <button type="button" className="secondary-button" disabled={!canSend || queuedState!=='ready'} onClick={()=>void sendTurn(queue)}>核实排队提交</button> :
            <button type="button" className="tool" title="撤回排队消息" aria-label="撤回排队消息" disabled={locked} onClick={()=>void withdraw()}><RotateCcw size={15}/></button>}
        </div>}
        {currentChange && changeState && <div className="pending-input" role="status">
          <CornerDownLeft size={15}/><strong>{{sending:'发送中',unknown:'尚未确认',rejected:'未受理',accepted:'等待应用',applied:'已应用',expired:'未应用'}[changeState]}</strong>
          <span title={currentChange.request.text}>{currentChange.request.text}</span>
          {changeState==='unknown' && <button type="button" className="secondary-button" onClick={()=>void adjust(currentChange.request)}>核实调整</button>}
          {['expired','rejected'].includes(changeState) && <button type="button" className="tool" title="取回指令" aria-label="取回指令" onClick={()=>{setDraft([draft,currentChange.request.text].filter(Boolean).join('\n'));setChange(null);}}><RotateCcw size={15}/></button>}
          {changeState==='applied' && <button type="button" className="tool" title="关闭" aria-label="关闭调整回执" onClick={()=>setChange(null)}><X size={15}/></button>}
        </div>}
        <label className="sr-only" htmlFor="message">给 forme 的消息</label>
        <DraftInput key={'text:'+draftKey} id="message" value={pending==='turn'?'':draft} edit={setDraft} problem={setError}
          session={session} api={api} active={active} canAttach={!!canAttach} canChoose={available&&!!models.length}
          workspace={activeScope??runtime?.workspace??null} files={files} rows={bound && !seed.target ? 7 : 2}
          onKeyDown={e=>{
            if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229) {
              e.preventDefault();
              if(!e.repeat && !confirming) {
                if(running) enqueue();
                else e.currentTarget.form?.requestSubmit();
              }
            }
          }}
          maxLength={6000 - (bound && seed.target ? context.length : 0)} required={pending!=='turn'} disabled={locked || currentSession?.archived}
          placeholder={canGuide ? '补充要求，或安排下一轮…' : bound && seed.target ? '这次具体要做什么？' : '给 forme 发消息，@ 引用资料，/ 查看快捷操作'} />
        {bound && seed.target && context.length + draft.length > 6000 && <p className="form-error" role="alert">交办内容与任务合计超过 6000 字，请缩短。</p>}
        {vision&&<span className="compose-note">{staleImage?'看图模型已变化，请重新选择。':'本轮发送 '+vision.files.length+' 张原图给 '+model?.name}
          <button type="button" className="tool" disabled={locked} onClick={()=>storeConsent(null)}>取消看图</button></span>}
        {invalidOptions && !staleImage && <p role="alert" className="form-error">原模型不可用，请重新选择。</p>}
        {options.fast && <span className="compose-note">Fast 已开启，优先处理可能增加费用</span>}
        {(bound||pending) && <span className="compose-note">{pending ? '正在核实原操作' : seed?.label}</span>}
          {canGuide && <div className="turn-input-actions">
            <button type="button" className="tool" title="在下一次决策前应用" disabled={files.length>0 || changing || !draft.trim() || !events.watermark || events.gap} onClick={()=>void adjust()}><CornerDownLeft size={15}/>调整当前任务</button>
            <button type="button" className="tool" title="本轮完成后发送，暂存 30 分钟" disabled={files.length>0 || loadingDefaults || invalidOptions || queueLoading || changing || !!queue || !draft.trim()} onClick={enqueue}><ListPlus size={15}/>排到下一轮</button>
          </div>}
        <div className="composer-footer compose-row">
          <label className="tool attachment-button" title="添加文件"><Plus size={19}/><input type="file" multiple aria-label="添加附件" onChange={e=>{if(e.target.files)stage(e.target.files);e.target.value='';}} disabled={!canAttach} /></label>
          <ComposerBar draft={{text:(bound&&seed.target?context:'')+draft,files,turns:history.turns}} preferences={preferences} options={options} models={models} available={available} change={value=>{if(value.model!==options.model)storeConsent(null);setOptions(value);}}
            events={history.turns.at(-1)?.events.events??[]} empty={!history.turns.length&&!history.loading}
            disabled={locked || !runtime || !!currentSession?.archived}/>
          {running ? <button type="button" className="primary-button round-send" title="停止生成" aria-label="停止生成" onClick={()=>void cancel()}><Square fill="currentColor"/></button> :
          <button className="primary-button round-send" title={pending==='turn'?'核实原提交':'发送'} aria-label={pending==='turn'?'核实原提交':'发送'} disabled={busy || confirming || pending === 'upload' || sessionActionsLocked || workspaceBusy || workspaceChange !== null || !runtime || currentSession?.archived || (!pending && (loadingDefaults || invalidOptions || !draft.trim() || !!queue || queueLoading))}>{pending==='turn'?'核实原提交':<ArrowUp/>}</button>}</div>
      </form>
    </div>{detailsOpen && <aside className="details-panel" aria-label="任务详情">
      <button className="secondary-button" onClick={() => setDetailsOpen(false)}>收起详情</button><h2>任务详情</h2><p className="status-pill">{summary ? statusLabel(summary.status) : '正在读取详情'}</p>
      <dl><div><dt>实际运行工作空间</dt><dd>{summary?.workspace ?? '尚无可显示的运行绑定'}</dd></div><div><dt>事件进度</dt><dd>{events.watermark}</dd></div><div><dt>验证与结果</dt><dd>{summary?.result ? '已记录运行结果，请查看详情' : '尚未确认'}</dd></div></dl>
      {summary && !isFinished(summary.status) && <button className="secondary-button" onClick={() => void cancel()}>请求停止任务</button>}
      <p className="muted small">停止请求不代表动作已经停止；以服务器终态为准。</p>
      {events.events.map((event) => <details className="event-row" key={event.event_id}><summary>#{event.stream_seq} · {event.kind}</summary><pre>{JSON.stringify(event.payload, null, 2)}</pre></details>)}
    </aside>}</div>
  </section>;
}

export function statusLabel(status: RunSummary['status']): string {
  return { Accepted: '已接收', Running: '处理中', Waiting: '等待处理', Complete: '运行已完成', Aborted: '已停止', Failed: '运行失败', Limited: '达到运行边界' }[status];
}
