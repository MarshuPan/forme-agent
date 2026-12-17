import { usePreferences } from './use-preferences.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, WorkbenchClient } from './api/client.ts';
import type { HostStatus, RunSummary, RuntimeView, SessionResponse, SessionView, WorkbenchSessionRecord } from './types.ts';
import { Entry } from './components/Entry.tsx';
import { AccountFooter } from './components/ComposerBar.tsx';
import { Conversation } from './components/Conversation.tsx';
import { ConversationList } from './components/ConversationList.tsx';
import { Settings } from './components/Views.tsx';
import { BrainInbox, CognitionView } from './components/BrainViews.tsx';
import { GoalWorkspaces } from './components/GoalWorkspaces.tsx';
import { useAssignmentHistory } from './components/AssignmentHistory.tsx';
import type { AssignmentView } from './assignments.ts';
import type { GoalDraft, Suggestion } from './goal-workspaces.ts';
import { Brain, Inbox, Layers3, MessagesSquare, Settings2, SquarePen } from 'lucide-react';
import { mergeObservedRun } from './conversation-view.ts';
import type { MaterialLifecycleTarget } from './memory-material.ts';
import { createAuthInvalidationSync } from './auth-sync.ts';
import { createSessionVisibilityGuard } from './session-visibility.ts';
import { CoreReadinessCancelled, waitForCoreReady } from './core-readiness.ts';

const tabs = [
  ['conversation', '主脑', MessagesSquare, '把任务交给 forme，持续推进'],
  ['workspace', '工作区', Layers3, '项目、目标与长期任务'],
  ['inbox', '收件箱', Inbox, '审批、建议与需要你决定的事项'],
  ['cognition', '记忆与认知', Brain, '查看 forme 如何理解你和正在形成的判断'],
  ['settings', '设置', Settings2, '模型、渠道、能力与产品维护'],
] as const;
type Tab = typeof tabs[number][0];

export function App() {
  const [entry, setEntry] = useState<'checking' | 'unclaimed' | 'login' | 'ready' | 'unavailable'>('checking');
  const [session, setSession] = useState<SessionView | null>(null);
  const [runtime, setRuntime] = useState<RuntimeView | null>(null);
  const [productStatus, setProductStatus] = useState<HostStatus | null>(null);
  const [coreConnecting, setCoreConnecting] = useState(false);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [sessions, setSessions] = useState<WorkbenchSessionRecord[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  const [draftRevision, setDraftRevision] = useState(0);
  const navigation = useRef(0);
  const resumeSession = useRef(new URLSearchParams(location.hash.slice(1)).get('conversation'));
  const [conversationPending, setConversationPending] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const [tab, setTab] = useState<Tab>(() => !resumeSession.current && matchMedia('(min-width: 1100px)').matches ? 'workspace' : 'conversation');
  const [seed, setSeed] = useState<GoalDraft | null>(null);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [wide, setWide] = useState(() => matchMedia('(min-width: 1100px)').matches);
  const companion = tab === 'workspace' && wide;
  useEffect(() => {
    const query = matchMedia('(min-width: 1100px)');
    const change = () => setWide(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const [jump,setJump]=useState<{session:string;run:string}|null>(null);
  const [menu, setMenu] = useState(false);
  const mobileMenuButton = useRef<HTMLButtonElement>(null);
  const firstMobileNavItem = useRef<HTMLButtonElement>(null);
  const wasMenuOpen = useRef(false);
  const [issue, setIssue] = useState('');
  const [materialTarget, setMaterialTarget] = useState<MaterialLifecycleTarget | null>(null);
  const authSync = useRef<ReturnType<typeof createAuthInvalidationSync> | null>(null);
  const coreProbe = useRef<AbortController | null>(null);
  const consumeMaterialTarget = useCallback(() => setMaterialTarget(null), []);
  const clear = useCallback((notifyPeers = true) => {
    coreProbe.current?.abort();
    coreProbe.current = null;
    if (notifyPeers) authSync.current?.notifyInvalidated();
    navigation.current++;
    setSeed(null); setSuggestion(null); setTab('conversation');
    setSession(null); setRuntime(null); setProductStatus(null); setCoreConnecting(false); setRuns([]); setSessions([]); setSelected(null); setSelectedSession(null); setMaterialTarget(null); setConversationPending(false); setMenu(false); setEntry('login');
  }, []);
  const api = useMemo(() => new WorkbenchClient(fetch, clear), [clear]);
  const refreshRuns = useCallback(async () => { const items = await api.runs(); setRuns((current) => items.map((run) => current.find((item) => item.run === run.run && item.last_stream_seq > run.last_stream_seq) ?? run)); }, [api]);
  const observeRun = useCallback((run: RunSummary) => { setRuns((items) => mergeObservedRun(items, run)); }, []);
  const refreshSessions = useCallback(async () => { const view = await api.workbenchSessions(); setSessions(view.sessions); }, [api]);
  const rememberSession = useCallback((record: WorkbenchSessionRecord) => {
    setSessions((current) => [record, ...current.filter((item) => item.session !== record.session)]);
  }, []);
  const chooseSession = useCallback((value: string | null) => {
    setJump(null);setSelectedSession(value);
    const url = new URL(location.href);
    url.hash = value ? new URLSearchParams({ conversation: value }).toString() : '';
    history.replaceState(null, '', url);
  }, []);
  useEffect(() => {
    const value = resumeSession.current;
    if (value && navigation.current === 0 && sessions.some((item) => item.session === value)) {
      resumeSession.current = null; chooseSession(value);
    }
  }, [sessions, chooseSession]);
  const refreshCore = useCallback(async () => {
    coreProbe.current?.abort();
    const controller = new AbortController();
    coreProbe.current = controller;
    setCoreConnecting(true);
    try {
      try {
        const status = await api.productStatus();
        if (!controller.signal.aborted) setProductStatus(status);
      } catch (problem) {
        if (!controller.signal.aborted) setIssue(problem instanceof Error ? problem.message : '产品状态暂不可用。');
      }
      await waitForCoreReady(async () => {
        const readiness = await api.runtimeReadiness();
        if (readiness.state !== 'ready') {
          throw new ApiError(503, 'CoreNotReady', '主脑尚未完成就绪检查。');
        }
        return readiness;
      }, { signal: controller.signal });
      const next = await api.runtime();
      if (controller.signal.aborted) return;
      setRuntime(next); setIssue('');
      try { setProductStatus(await api.productStatus()); }
      catch (problem) { if (!controller.signal.aborted) setIssue(problem instanceof Error ? problem.message : '产品状态暂不可用。'); }
      try { await Promise.all([refreshSessions(), refreshRuns()]); }
      catch (problem) { if (!controller.signal.aborted) setIssue(problem instanceof Error ? problem.message : '工作台历史暂不可用。'); }
    } catch (problem) {
      if (controller.signal.aborted || problem instanceof CoreReadinessCancelled) return;
      setRuntime(null); setIssue(problem instanceof Error ? problem.message : '主脑服务暂不可用。');
    } finally {
      if (coreProbe.current === controller) { coreProbe.current = null; setCoreConnecting(false); }
    }
  }, [api, refreshRuns, refreshSessions]);
  function authenticated(view: SessionResponse) { setSession(view.session); setEntry('ready'); }

  useEffect(() => {
    if (menu) {
      firstMobileNavItem.current?.focus();
    } else if (wasMenuOpen.current) {
      const trigger = mobileMenuButton.current;
      if (trigger?.getClientRects().length) trigger.focus();
      else document.getElementById('main-content')?.focus();
    }
    wasMenuOpen.current = menu;
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenu(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [menu]);

  useEffect(() => {
    const sync = createAuthInvalidationSync(() => {
      api.clear();
      clear(false);
    });
    authSync.current = sync;
    return () => {
      sync.close();
      if (authSync.current === sync) authSync.current = null;
    };
  }, [api, clear]);

  useEffect(() => {
    let closed = false;
    async function check() {
      try {
        const bootstrap = await api.bootstrap(); if (closed) return;
        if (!bootstrap.claimed) { setEntry('unclaimed'); return; }
        const view = await api.session(); if (!closed) authenticated(view);
      } catch (problem) {
        if (closed) return;
        setEntry(problem instanceof ApiError && problem.status === 401 ? 'login' : 'unavailable'); setIssue(problem instanceof Error ? problem.message : '服务暂不可用。');
      }
    }
    void check(); return () => { closed = true; };
  }, [api]);
  useEffect(() => {
    if (entry !== 'ready') return;
    void refreshCore();
    return () => { coreProbe.current?.abort(); };
  }, [entry, refreshCore]);
  useEffect(() => {
    if (entry !== 'ready') return;
    const guard = createSessionVisibilityGuard({
      verify: () => api.session(), hidden: () => document.hidden,
      conceal: () => document.documentElement.classList.add('privacy-hidden'),
      reveal: () => document.documentElement.classList.remove('privacy-hidden'),
      invalidated: () => { api.clear(); clear(false); },
    });
    const hide = () => guard.hide();
    const show = () => { void guard.show(); };
    const visibility = () => { if (document.hidden) hide(); else show(); };
    const timer = setInterval(() => void guard.check(), 60_000);
    window.addEventListener('pagehide', hide); window.addEventListener('pageshow', show);
    document.addEventListener('visibilitychange', visibility);
    return () => { clearInterval(timer); window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show); document.removeEventListener('visibilitychange', visibility); guard.close(); };
  }, [api, clear, entry]);

  async function logout() {
    setLoggingOut(true);
    try { await api.logout(); clear(); }
    catch (problem) { setIssue(problem instanceof Error ? problem.message : '退出结果未确认。'); }
    finally { setLoggingOut(false); }
  }
  function openSession(value: string,run?:string) {
    if (conversationPending) return;
    setSeed(null); navigation.current++; chooseSession(value); if(run)setJump({session:value,run}); setSelected(null); setTab('conversation'); setMenu(false);
  }
  function prepare(draft: GoalDraft) {
    if (conversationPending) return;
    newConversation();
    setSeed(draft);
    if (wide) setTab('workspace');
  }
  function newConversation() {
    setSeed(null);
    navigation.current++; chooseSession(null); setSelected(null); setTab('conversation'); setMenu(false); setDraftRevision((value) => value + 1);
  }
  function open(run: string) {
    if (conversationPending) return;
    const request = ++navigation.current;
    const show = (item: RunSummary) => {
      if (navigation.current !== request) return;
      setSeed(null); chooseSession(item.session); setSelected(item.run); setTab('conversation'); setMenu(false);
    };
    const known = runs.find((item) => item.run === run);
    if (known) show(known);
    else void api.run(run).then(show).catch((problem) => { if (navigation.current === request) setIssue(problem instanceof Error ? problem.message : '对话暂不可读。'); });
  }
  const preferences = usePreferences(api, entry === 'ready' && !loggingOut ? session?.account_ref ?? null : null);
  const historyView = useAssignmentHistory(api, entry === 'ready' && !loggingOut ? session?.account_ref ?? null : null,
    sessions, runs, tab === 'workspace' && !!runtime, refreshRuns, refreshSessions);
  function resumeAssignment(row: AssignmentView) {
    if (conversationPending) return;
    navigation.current++; setSeed(null); chooseSession(row.item.session); setSelected(row.run?.run ?? null);
    setTab(wide ? 'workspace' : 'conversation'); setMenu(false);
  }
  const serviceLabel = runtime ? '主脑已连接' : coreConnecting ? '主脑启动中' : productStatus ? productStatusLabel(productStatus) : '已登录 · 主脑离线';

  return <><a href="#main-content" className="skip-link">跳到主要内容</a><header className="topbar">
    <a className="brand" href="/" aria-label="forme 首页"><img className="brand-mark" src="/forme-logo.png" width="36" height="36" alt="" /><span className="brand-word">forme</span></a>
    <div className="topbar-context"><span className="context-label">默认范围</span><strong>{runtime?.workspace ?? '本机工作区'}</strong></div>
    <div className="topbar-actions">
      <span className="service-state" title={serviceLabel}><i data-ready={Boolean(runtime)} />{entry === 'ready' ? serviceLabel : entry === 'checking' ? '连接本机服务' : '持续任务工作台'}</span>
      {entry === 'ready' && <><button ref={mobileMenuButton} className="mobile-menu icon-button" aria-expanded={menu} aria-controls="main-navigation" aria-label={menu ? '关闭导航' : '打开导航'} onClick={() => setMenu((v) => !v)}>{menu ? '×' : '☰'}</button></>}
    </div>
  </header>
    {['unclaimed', 'login'].includes(entry) && <Entry key={entry} api={api} unclaimed={entry === 'unclaimed'} authenticated={authenticated} />}
    {entry === 'checking' && <main id="main-content" className="entry-status" role="status">正在确认本机服务与登录状态…</main>}
    {entry === 'unavailable' && <main id="main-content" className="entry-status"><h1>暂时无法连接</h1><p role="alert">{issue}</p><button className="primary-button" onClick={() => location.reload()}>重新检查</button></main>}
    {entry === 'ready' && session && <div className="app-shell"><aside className={`sidebar ${menu ? 'is-open' : ''}`} id="main-navigation">

      <button className="new-task-button" disabled={conversationPending} onClick={newConversation}><SquarePen size={17} /><span>新对话</span></button>
      <nav aria-label="主导航" className="nav-groups">
        <div className="nav-group"><span className="nav-group-label">工作</span>{tabs.slice(0, 2).map(([key, label, Icon, description], index) => <button key={key} title={description} ref={index === 0 ? firstMobileNavItem : undefined} className={`nav-item ${tab === key ? 'active' : ''}`} aria-current={tab === key ? 'page' : undefined} onClick={() => { setTab(key); if (key === 'conversation') setWorkspaceRevision((value) => value + 1); setMenu(false); }}><span className="nav-icon" aria-hidden="true"><Icon size={17} /></span><span className="nav-label">{label}</span>{key === 'conversation' && runs.some((run) => !['Complete', 'Aborted', 'Failed'].includes(run.status)) && <span className="nav-badge">{runs.filter((run) => !['Complete', 'Aborted', 'Failed'].includes(run.status)).length}</span>}</button>)}</div>
        <div className="nav-group"><span className="nav-group-label">理解</span>{tabs.slice(2, 4).map(([key, label, Icon, description]) => <button key={key} title={description} className={`nav-item ${tab === key ? 'active' : ''}`} aria-current={tab === key ? 'page' : undefined} onClick={() => { setTab(key); setMenu(false); }}><span className="nav-icon" aria-hidden="true"><Icon size={17} /></span><span className="nav-label">{label}</span>{key === 'inbox' && runs.some((run) => run.status === 'Waiting') && <span className="nav-badge">!</span>}</button>)}</div>
      </nav>
      <ConversationList preferences={preferences} key={session.account_ref} api={api} sessions={sessions} runs={runs} current={selectedSession} locked={conversationPending} open={openSession}/>
      <AccountFooter name={session.login_name} busy={loggingOut} active={tab==='settings'} settings={()=>{setTab('settings');setMenu(false);}} logout={()=>void logout()} />
    </aside><main id="main-content" className="main-content" tabIndex={-1} key={session.account_ref}>
      <div className="main-statusbar"><div><span className="breadcrumb-root">forme</span><span className="breadcrumb-separator">/</span><span>{tabs.find(([key]) => key === tab)?.[1]}</span></div><div className="main-status-actions"><span className="secure-label"><span className="secure-dot" />{serviceLabel}</span></div></div>
      <div className={companion ? 'work-area split' : 'work-area'}>
      <div hidden={tab !== 'workspace'} className="workspace-pane"><GoalWorkspaces api={api} runtime={runtime} open={open} ask={prepare} locked={conversationPending}
        activity={{ history: historyView, selected: selectedSession, resume: resumeAssignment }}
        suggestion={suggestion} resetSuggestion={() => setSuggestion(null)} /></div>
      <div className="brain-pane" hidden={tab !== 'conversation' && !companion}><Conversation preferences={preferences} jump={jump} seed={seed} compact={companion}
        assignment={historyView.views.find((row) => row.item.session === selectedSession)?.item}
        workspaces={() => setTab('workspace')} reviewPlan={(value) => { if (seed?.plan) setSuggestion({ source: seed.plan, answer: value }); setTab('workspace'); }}
        active={(tab === 'conversation' || companion) && !loggingOut} api={api} runtime={runtime} runs={runs} sessions={sessions} selected={selected} select={setSelected} session={selectedSession} setSession={chooseSession} rememberSession={rememberSession} newConversation={newConversation} draftRevision={draftRevision} refresh={refreshRuns} refreshSessions={refreshSessions} observed={observeRun} workspaceRevision={workspaceRevision} onPendingChange={setConversationPending} /></div>
      </div>
      {tab === 'inbox' && <BrainInbox api={api} open={open} />}
      {tab === 'cognition' && <CognitionView api={api} open={open} prepareForgetting={(target) => { setMaterialTarget(target); setTab('settings'); setMenu(false); }} />}
      {tab === 'settings' && <Settings api={api} runtime={runtime} issue={issue} refresh={() => void refreshCore()} signedOut={clear} materialTarget={materialTarget} consumeMaterialTarget={consumeMaterialTarget} />}
    </main></div>}
  </>;
}

function productStatusLabel(status: HostStatus): string {
  switch (status.core_health) {
    case 'unconfigured': return '主脑未配置';
    case 'starting': return '主脑启动中';
    case 'stopped': return '主脑已停止';
    case 'ready': return '主脑正在接入';
    case 'degraded': return '主脑受限';
    case 'unreachable': return '主脑不可达';
  }
}
