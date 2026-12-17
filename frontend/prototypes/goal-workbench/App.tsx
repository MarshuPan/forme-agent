import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { initialWorkspaces, taskCounts } from './model.ts';
import type { Bot, BotTab, Project, TaskItem, Workspace } from './model.ts';

type Section = 'workspaces' | 'workspace' | 'brain' | 'inbox';

interface BrainTurn { id: number; question: string; answer: string }
interface LocalReply { id: number; title: string; body: string; scope: string }

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    brain: 'M9 18V5.5a3.5 3.5 0 0 0-7 0v7a3.5 3.5 0 0 0 7 0M9 7H6m3 7H6m9 4V5.5a3.5 3.5 0 0 1 7 0v7a3.5 3.5 0 0 1-7 0m0-5h3m-3 5h3M9 8a3 3 0 0 0 0 6m6-6a3 3 0 0 1 0 6',
    inbox: 'M4 4h16v12h-4l-2 3h-4l-2-3H4zM4 13h5l2 3h2l2-3h5',
    folder: 'M3 6.5h7l2 2h9v10H3zM3 6.5V5h6l2 1.5',
    bot: 'M12 3v3m-6 4h12M8 14h.01M16 14h.01M7 20h10a3 3 0 0 0 3-3v-5a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v5a3 3 0 0 0 3 3zM10 17h4',
    project: 'M4 4h16v16H4zM8 9h8M8 13h8M8 17h5',
    chat: 'M4 5h16v12H9l-5 4zM8 9h8M8 13h6',
    file: 'M6 3h8l4 4v14H6zM14 3v5h5M9 12h6M9 16h6',
    plug: 'M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-6 6m0 0v4m0-4a6 6 0 0 1-6-6z',
    settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0-5v2m0 14v2m9-9h-2M5 12H3m15.36-6.36-1.42 1.42M7.06 16.94l-1.42 1.42m12.72 0-1.42-1.42M7.06 7.06 5.64 5.64',
    send: 'M4 12h15m-6-6 6 6-6 6',
    plus: 'M12 5v14M5 12h14',
    chevron: 'm9 18 6-6-6-6',
    down: 'm6 9 6 6 6-6',
    check: 'm5 12 4 4L19 6',
    clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
    calendar: 'M7 3v3m10-3v3M4 8h16M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1zM8 12h3m-3 4h3m3-4h2',
    pause: 'M8 5h3v14H8zm5 0h3v14h-3z',
    sparkle: 'm12 3 1.5 6.5L20 12l-6.5 1.5L12 20l-1.5-6.5L4 12l6.5-2.5zM19 3v4m2-2h-4',
    shield: 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11zm-4-11 3 3 5-6',
    activity: 'M3 12h4l3-8 4 16 3-8h4',
    layers: 'm12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5M3 16l9 5 9-5',
    search: 'M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM16 16l5 5',
    menu: 'M4 6h16M4 12h16M4 18h16',
    close: 'M6 6l12 12M18 6 6 18',
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.sparkle} /></svg>;
}

function statusLabel(state: TaskItem['state']) {
  return { 'needs-you': '需要你决定', 'in-progress': '正在推进', waiting: '等待条件', planned: '计划中', closed: '已完成' }[state];
}

function App() {
  const [workspaces, setWorkspaces] = useState(initialWorkspaces);
  const [workspaceId, setWorkspaceId] = useState('product');
  const [selectedBotId, setSelectedBotId] = useState('builder');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [section, setSection] = useState<Section>('workspace');
  const [botTab, setBotTab] = useState<BotTab>('home');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>('T-041');
  const [expandedTasks, setExpandedTasks] = useState<string[]>(['T-041']);
  const [brainInput, setBrainInput] = useState('');
  const [brainTurns, setBrainTurns] = useState<BrainTurn[]>([]);
  const [localReplies, setLocalReplies] = useState<LocalReply[]>([]);
  const [notice, setNotice] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [brainOpen, setBrainOpen] = useState(false);

  const workspace = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0];
  const bot = selectedBotId ? workspace.bots.find((item) => item.id === selectedBotId) ?? null : null;
  const project = workspace.projects.find((item) => item.id === projectId) ?? null;
  const allPending = useMemo(() => workspaces.flatMap((item) => item.bots.flatMap((person) => person.tasks
    .filter((task) => task.state === 'needs-you').map((task) => ({ workspace: item, bot: person, task })))), [workspaces]);

  function chooseWorkspace(next: Workspace) {
    setWorkspaceId(next.id);
    setSection('workspace');
    setProjectId(null);
    setSelectedBotId('');
    setBotTab('home');
    setMobileNavOpen(false);
  }

  function showWorkspaces() {
    setSection('workspaces');
    setProjectId(null);
    setSelectedBotId('');
    setMobileNavOpen(false);
  }

  function patchBot(botId: string, change: (current: Bot) => Bot) {
    setWorkspaces((items) => items.map((item) => item.id === workspaceId
      ? { ...item, bots: item.bots.map((current) => current.id === botId ? change(current) : current) }
      : item));
  }

  function answerTask(botId: string, taskId: string, answer: string) {
    patchBot(botId, (current) => ({ ...current, tasks: current.tasks.map((task) => task.id === taskId
      ? { ...task, state: 'in-progress', question: undefined, summary: `已收到「${answer}」。决定已留给主脑确认后安排下一步。`, updated: '刚刚', activity: [`已选择「${answer}」`, ...task.activity] }
      : task) }));
    setNotice('选择已记录在本地预览。没有触发执行、Connector 或正式审批。');
    setBrainTurns((items) => [...items, { id: Date.now(), question: answer, answer: `我记下了「${answer}」。正式运行需要主脑检查当前项目范围和权限。` }]);
  }

  function toggleAutomation(botId: string, automationId: string) {
    patchBot(botId, (current) => ({ ...current, automations: current.automations.map((item) => item.id === automationId ? { ...item, enabled: !item.enabled } : item) }));
    setNotice('计划状态只在本地预览中切换，没有创建真实触发。');
  }

  function sendBrainMessage(event: FormEvent) {
    event.preventDefault();
    const text = brainInput.trim();
    if (!text) return;
    setBrainTurns((items) => [...items, { id: Date.now(), question: text, answer: '我会先检查当前工作区里的目标、项目和 Bot，再给出可审阅的方案。此处是界面预览，没有调用真实主脑。' }]);
    setBrainInput('');
  }

  function createBotTask(text: string, projectRef: string | null) {
    if (!bot || !text.trim()) return;
    const nextId = `T-${String(Math.floor(44 + Math.random() * 50)).padStart(3, '0')}`;
    const task: TaskItem = {
      id: nextId, title: text.trim(), state: 'planned', summary: '已登记为本地预览交办，等待主脑编排。', projectId: projectRef,
      source: projectRef ? `项目 · ${workspace.projects.find((item) => item.id === projectRef)?.name}` : 'Bot 独立交办',
      doneMeans: '待主脑根据目标补充可核对的完成依据。', updated: '刚刚', activity: ['用户提交了预览交办', '等待主脑建议执行路线'],
    };
    patchBot(bot.id, (current) => ({ ...current, tasks: [task, ...current.tasks], chats: [{ id: nextId, title: task.title, origin: task.source, updated: '刚刚', excerpt: task.summary }, ...current.chats] }));
    setSelectedTaskId(nextId);
    setBotTab('home');
    setNotice('交办已放入本地预览队列，没有创建真实运行。');
  }

  return <div className={brainOpen ? 'app-shell brain-open' : 'app-shell'}>
    {mobileNavOpen && <button className="mobile-scrim" aria-label="关闭导航" onClick={() => setMobileNavOpen(false)} />}
    <aside className={mobileNavOpen ? 'sidebar mobile-open' : 'sidebar'} aria-label="forme 导航">
      <button className="brand" onClick={showWorkspaces}><img src="/forme-logo.png" alt="" width="36" height="36" />forme<span>.</span></button>
      <button className={section === 'brain' ? 'global-link active' : 'global-link'} onClick={() => { setSection('brain'); setProjectId(null); }}><Icon name="brain" />主脑</button>
      <button className={section === 'inbox' ? 'global-link active' : 'global-link'} onClick={() => { setSection('inbox'); setProjectId(null); }}><Icon name="inbox" />收件箱{allPending.length > 0 && <b>{allPending.length}</b>}</button>
      <div className="sidebar-divider" />
      <div className="sidebar-section-heading"><button className="sidebar-section-title" onClick={showWorkspaces}>目标工作区</button><button title="预览不能创建工作区"><Icon name="plus" size={15} /></button></div>
      <nav className="workspace-list" aria-label="目标工作区列表">
        {workspaces.map((item) => <div className="workspace-group" key={item.id}>
          <button className={workspace.id === item.id && section === 'workspace' && !project ? 'workspace-link active' : 'workspace-link'} onClick={() => chooseWorkspace(item)}>
            <Icon name="layers" size={16} /><span>{item.name}</span><small>{item.bots.length + item.projects.length}</small>
          </button>
          {workspace.id === item.id && <div className="workspace-children">
            {item.bots.map((person) => <button className={!project && selectedBotId === person.id && section === 'workspace' ? 'child-link selected' : 'child-link'} key={person.id} onClick={() => { setSelectedBotId(person.id); setProjectId(null); setSection('workspace'); setBotTab('home'); setMobileNavOpen(false); }}>
              <span className="child-icon"><Icon name="bot" size={15} /></span><span>{person.name}</span>{taskCounts(person).needsYou > 0 && <i className="child-dot" />}
            </button>)}
            {item.projects.map((entry) => <button className={project?.id === entry.id && section === 'workspace' ? 'child-link selected' : 'child-link'} key={entry.id} onClick={() => { setProjectId(entry.id); setSection('workspace'); setMobileNavOpen(false); }}>
              <span className="child-icon"><Icon name="project" size={15} /></span><span>{entry.name}</span>{entry.state === '等待确认' && <i className="child-dot" />}
            </button>)}
          </div>}
        </div>)}
      </nav>
      <div className="sidebar-bottom"><button className="global-link" onClick={() => setNotice('资料目录处于 UI 规划预览。')}><Icon name="file" />资料与扩展</button><button className="global-link" onClick={() => setNotice('正式记忆和认知查看主脑投影。')}><Icon name="settings" />记忆与认知</button></div>
    </aside>

    <header className="topbar"><button className="mobile-menu" aria-label="打开导航" onClick={() => setMobileNavOpen(true)}><Icon name="menu" /></button><span className="topbar-context">{section === 'workspaces' ? '目标工作区' : section === 'brain' ? '主脑' : section === 'inbox' ? '收件箱' : `${workspace.name}${project ? ` / ${project.name}` : bot ? ` / ${bot.name}` : ''}`}</span><span className="preview-pill"><i />本地 UI 预览</span><button className="brain-toggle" aria-expanded={brainOpen} onClick={() => setBrainOpen((open) => !open)}><Icon name="brain" size={15} />主脑</button></header>

    <main className="main-view" id="main-content">
      {notice && <button className="notice-bar" role="status" onClick={() => setNotice('')}><span><Icon name="info" size={15} />{notice}</span><strong>×</strong></button>}
      {section === 'workspaces' && <WorkspacesOverview workspaces={workspaces} onOpen={chooseWorkspace} />}
      {section === 'brain' && <BrainWorkspace workspaces={workspaces} onSelect={(id) => { const next = workspaces.find((item) => item.id === id); if (next) chooseWorkspace(next); }} />}
      {section === 'inbox' && <InboxPage items={allPending} onOpen={(workspaceRef, botRef, taskRef) => {
        setWorkspaceId(workspaceRef); setSelectedBotId(botRef); setProjectId(null); setSection('workspace'); setBotTab('home'); setSelectedTaskId(taskRef); setExpandedTasks((items) => items.includes(taskRef) ? items : [...items, taskRef]);
      }} />}
      {section === 'workspace' && project && <ProjectPage workspace={workspace} project={project} onOpenBot={(id) => { setSelectedBotId(id); setProjectId(null); setBotTab('home'); }} onReply={(reply) => setLocalReplies((items) => [{ id: Date.now(), title: project.name, body: reply, scope: '项目内直接回复' }, ...items])} replies={localReplies.filter((item) => item.title === project.name)} />}
      {section === 'workspace' && !project && bot && <BotWorkspace key={bot.id} workspace={workspace} bot={bot} tab={botTab} setTab={setBotTab} selectedTaskId={selectedTaskId} expandedTasks={expandedTasks} setExpandedTasks={setExpandedTasks}
        onAnswer={(taskId, answer) => answerTask(bot.id, taskId, answer)} onToggle={(automation) => toggleAutomation(bot.id, automation)} onTask={(text, projectRef) => createBotTask(text, projectRef)} onUpdate={(change) => patchBot(bot.id, (current) => ({ ...current, ...change }))} />}
      {section === 'workspace' && !project && !bot && <WorkspaceOverview workspace={workspace} onOpenBot={(id) => { setSelectedBotId(id); setBotTab('home'); }} onOpenProject={(id) => setProjectId(id)} />}
    </main>

    <BrainPanel context={section === 'workspaces' ? '全部目标工作区' : project ? `项目 · ${project.name}` : bot ? `Bot · ${bot.name}` : workspace.name} turns={brainTurns} input={brainInput} setInput={setBrainInput} send={sendBrainMessage} onClose={() => setBrainOpen(false)} />
  </div>;
}

function WorkspacesOverview({ workspaces, onOpen }: { workspaces: Workspace[]; onOpen: (workspace: Workspace) => void }) {
  const bots = workspaces.reduce((total, workspace) => total + workspace.bots.length, 0);
  const projects = workspaces.reduce((total, workspace) => total + workspace.projects.length, 0);
  const needsYou = workspaces.reduce((total, workspace) => total + workspace.bots.reduce((count, bot) => count + taskCounts(bot).needsYou, 0), 0);

  return <section className="overview-page">
    <div className="workspace-heading"><div><p className="eyebrow">forme · 工作总览</p><h1>按目标组织工作</h1><p>主脑持续了解各个工作区，并在需要判断时把问题交回给你。</p></div><span className="scope-badge"><Icon name="brain" size={15} />主脑统一协调</span></div>
    <div className="overview-metrics"><Metric label="目标工作区" value={workspaces.length} icon="layers" /><Metric label="Bot" value={bots} icon="bot" /><Metric label="项目" value={projects} icon="project" /><Metric label="需要你决定" value={needsYou} icon="inbox" alert /></div>
    <section className="panel-section workspace-catalog">
      <SectionHeader title="目标工作区" subtitle="每个空间围绕一个长期目标，可包含 Bot、项目或两者兼有。" count={workspaces.length} />
      <div className="workspace-card-grid">{workspaces.map((workspace) => {
        const running = workspace.bots.reduce((total, bot) => total + taskCounts(bot).inProgress, 0);
        const pending = workspace.bots.reduce((total, bot) => total + taskCounts(bot).needsYou, 0);
        return <button className="workspace-card" key={workspace.id} onClick={() => onOpen(workspace)}>
          <span className="workspace-card-top"><span><Icon name="layers" size={17} />{workspace.mode}</span><Icon name="chevron" size={16} /></span>
          <strong>{workspace.name}</strong>
          <p>{workspace.goal}</p>
          <span className="workspace-card-counts"><span>{workspace.bots.length} 个 Bot</span><span>{workspace.projects.length} 个项目</span></span>
          <span className="workspace-card-bottom">{pending} 项待决 · {running} 项推进中</span>
        </button>;
      })}</div>
    </section>
  </section>;
}

function WorkspaceOverview({ workspace, onOpenBot, onOpenProject }: { workspace: Workspace; onOpenBot: (id: string) => void; onOpenProject: (id: string) => void }) {
  const needsYou = workspace.bots.reduce((total, bot) => total + taskCounts(bot).needsYou, 0);
  return <section className="overview-page">
    <div className="workspace-heading"><div><p className="eyebrow">目标工作区 · {workspace.mode}</p><h1>{workspace.name}</h1><p>{workspace.goal}</p></div><span className="scope-badge"><Icon name="shield" size={15} />主脑持续管理</span></div>
    <div className="overview-metrics"><Metric label="需要你决定" value={needsYou} icon="inbox" /><Metric label="Bot" value={workspace.bots.length} icon="bot" /><Metric label="项目" value={workspace.projects.length} icon="project" /><Metric label="运行中" value={workspace.bots.reduce((sum, bot) => sum + taskCounts(bot).inProgress, 0)} icon="activity" /></div>
    <div className="overview-sections">
      <section className="panel-section"><SectionHeader title="Bot 团队" subtitle="每个 Bot 有自己的定义，执行仍由主脑安排。" count={workspace.bots.length} />
        {workspace.bots.length ? <div className="overview-grid">{workspace.bots.map((bot) => <button className="overview-card" key={bot.id} onClick={() => onOpenBot(bot.id)}>
          <span className="overview-card-top"><span className="bot-mark"><Icon name="bot" /></span><span className="scope-badge">{bot.executor} · {bot.machine.split(' · ')[0]}</span></span>
          <strong>{bot.name}</strong><p>{bot.purpose}</p><span className="overview-card-bottom">{taskCounts(bot).needsYou} 项待决 · {taskCounts(bot).inProgress} 项推进中<Icon name="chevron" size={15} /></span>
        </button>)}</div> : <EmptyHint title="先让主脑建议一支 Bot 团队" body="你可以在主脑里说明目标，审核角色、工作流和权限范围。" />}
      </section>
      <section className="panel-section"><SectionHeader title="项目组合" subtitle="项目跟踪交付，Bot 可选关联，也能独立工作。" count={workspace.projects.length} />
        {workspace.projects.length ? <div className="project-list">{workspace.projects.map((project) => <ProjectRow key={project.id} project={project} onClick={() => onOpenProject(project.id)} />)}</div> : <EmptyHint title="工作区可以只包含 Bot" body="Bot 可以独立接单，不需要先创建项目。" />}
      </section>
    </div>
  </section>;
}

function BotWorkspace({ workspace, bot, tab, setTab, selectedTaskId, expandedTasks, setExpandedTasks, onAnswer, onToggle, onTask, onUpdate }: {
  workspace: Workspace; bot: Bot; tab: BotTab; setTab: (tab: BotTab) => void; selectedTaskId: string | null; expandedTasks: string[]; setExpandedTasks: (update: string[] | ((items: string[]) => string[])) => void;
  onAnswer: (taskId: string, answer: string) => void; onToggle: (automation: string) => void; onTask: (text: string, project: string | null) => void; onUpdate: (change: Partial<Bot>) => void;
}) {
  const counts = taskCounts(bot);
  const nav: Array<{ id: BotTab; name: string; icon: string }> = [
    { id: 'home', name: '运行概览', icon: 'activity' }, { id: 'connectors', name: '连接器', icon: 'plug' },
    { id: 'chats', name: '对话', icon: 'chat' }, { id: 'files', name: '文件与记忆', icon: 'file' }, { id: 'settings', name: '角色设置', icon: 'settings' },
  ];
  return <section className="bot-page">
    <header className="entity-header"><div className="entity-avatar"><Icon name="bot" size={23} /></div><div className="entity-title"><p className="eyebrow">{workspace.name} · 执行角色</p><h1>{bot.name}</h1><p>{bot.purpose}</p></div><div className="entity-meta"><span className="running-dot" />{counts.inProgress} 项正在推进<span className="meta-divider" />{bot.executor} · {bot.machine}</div></header>
    <nav className="bot-tabs" aria-label="Bot 页面" role="tablist">{nav.map((item) => <button key={item.id} role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'bot-tab active' : 'bot-tab'} onClick={() => setTab(item.id)}><Icon name={item.icon} size={15} />{item.name}{item.id === 'home' && counts.needsYou > 0 && <b>{counts.needsYou}</b>}</button>)}</nav>
    {tab === 'home' && <BotHome workspace={workspace} bot={bot} counts={counts} expandedTasks={expandedTasks} setExpandedTasks={setExpandedTasks} onAnswer={onAnswer} onToggle={onToggle} />}
    {tab === 'connectors' && <Connectors bot={bot} onUpdate={onUpdate} />}
    {tab === 'files' && <Files bot={bot} />}
    {tab === 'chats' && <Chats workspace={workspace} bot={bot} onTask={onTask} />}
    {tab === 'settings' && <Settings bot={bot} onUpdate={onUpdate} />}
    {selectedTaskId && tab === 'home' && <span className="sr-only">已选中 {selectedTaskId}</span>}
  </section>;
}

function BotHome({ workspace, bot, counts, expandedTasks, setExpandedTasks, onAnswer, onToggle }: {
  workspace: Workspace; bot: Bot; counts: ReturnType<typeof taskCounts>; expandedTasks: string[]; setExpandedTasks: (update: string[] | ((items: string[]) => string[])) => void;
  onAnswer: (taskId: string, answer: string) => void; onToggle: (automation: string) => void;
}) {
  const groups: Array<{ state: TaskItem['state']; title: string; count: number }> = [
    { state: 'in-progress', title: '正在推进', count: counts.inProgress }, { state: 'waiting', title: '等待外部条件', count: counts.waiting },
    { state: 'planned', title: '计划中', count: counts.planned }, { state: 'closed', title: '已完成', count: counts.closed },
  ];
  return <div className="bot-home">
    <div className="summary-strip"><Metric label="需要你决定" value={counts.needsYou} icon="inbox" alert /><Metric label="正在推进" value={counts.inProgress} icon="activity" /><Metric label="等待条件" value={counts.waiting} icon="pause" /><Metric label="自动化" value={bot.automations.length} icon="calendar" /></div>
    <div className="bot-content-grid">
      <div className="bot-activity-column">
        <section className="panel-section attention-section"><SectionHeader title="需要你决定" subtitle="Bot 保留执行现场，等你给出方向。" count={counts.needsYou} icon="inbox" />
          {bot.tasks.filter((task) => task.state === 'needs-you').length ? bot.tasks.filter((task) => task.state === 'needs-you').map((task) => <DecisionCard key={task.id} task={task} workspace={workspace} expanded={expandedTasks.includes(task.id)} setExpandedTasks={setExpandedTasks} onAnswer={onAnswer} />)
            : <EmptyHint title="当前没有待处理决策" body="有 Bot 需要你确认范围、资料或执行步骤时，会在这里等待。" />}
        </section>
        {groups.map((group) => {
          const tasks = bot.tasks.filter((task) => task.state === group.state);
          if (!tasks.length) return null;
          return <section className="panel-section task-group" key={group.state}><SectionHeader title={group.title} count={group.count} icon={stateIcon(group.state)} /><div className="task-list">{tasks.map((task) => <TaskRow key={task.id} task={task} workspace={workspace} expanded={expandedTasks.includes(task.id)} setExpandedTasks={setExpandedTasks} />)}</div></section>;
        })}
      </div>
      <aside className="bot-secondary-column">
        <section className="panel-section"><SectionHeader title="计划与自动化" subtitle="触发时间和目标范围" count={bot.automations.length} icon="calendar" />
          {bot.automations.length ? <div className="automation-list">{bot.automations.map((item) => <article className="automation-card" key={item.id}><span className="automation-glyph"><Icon name={item.trigger.includes('新记录') ? 'activity' : 'calendar'} size={15} /></span><div className="automation-copy"><strong>{item.title}</strong><small>{item.trigger}</small><small>输出 · {item.destination}</small><small>最近运行 · {item.lastRun}</small></div><button className={item.enabled ? 'toggle on' : 'toggle'} aria-label={`${item.enabled ? '暂停' : '启用'}${item.title}`} aria-pressed={item.enabled} onClick={() => onToggle(item.id)}><span /></button></article>)}</div> : <EmptyHint title="没有自动化" body="默认由主脑手动接单。计划和触发需要单独确认。" />}
          <p className="preview-caption">此处开关只影响预览展示，不会安排任务。</p>
        </section>
        <section className="panel-section"><SectionHeader title="最近活动" count={Math.min(5, bot.tasks.length)} icon="clock" /><ol className="timeline-list">{bot.tasks.slice(0, 5).flatMap((task) => task.activity.slice(0, 1).map((entry, index) => <li key={`${task.id}:${index}`}><i /><div><strong>{entry}</strong><small>{task.title} · {task.updated}</small></div></li>))}</ol></section>
        <section className="scope-card"><p className="eyebrow">归属工作区</p><strong>{workspace.name}</strong><p>{workspace.goal}</p><span><Icon name="shield" size={13} />主脑维护目标与授权边界</span></section>
      </aside>
    </div>
  </div>;
}

function DecisionCard({ task, workspace, expanded, setExpandedTasks, onAnswer }: {
  task: TaskItem; workspace: Workspace; expanded: boolean; setExpandedTasks: (update: string[] | ((items: string[]) => string[])) => void; onAnswer: (taskId: string, answer: string) => void;
}) {
  const project = workspace.projects.find((item) => item.id === task.projectId);
  function toggleExpanded() { setExpandedTasks((items) => items.includes(task.id) ? items.filter((id) => id !== task.id) : [...items, task.id]); }
  return <article className="decision-card"><div className="decision-header"><span className="task-id">{task.id}</span><button className="decision-title" onClick={toggleExpanded}><strong>{task.title}</strong><span>{task.updated}</span></button><span className="state-label needs-you"><i />需要你决定</span></div>
    <p className="decision-summary">{task.summary}</p>
    {task.question && <div className="inline-question"><strong>{task.question.prompt}</strong><div className="answer-actions">{task.question.options.map((choice) => <button key={choice} className={choice === task.question?.recommended ? 'answer-choice recommended' : 'answer-choice'} onClick={() => onAnswer(task.id, choice)}>{choice}{choice === task.question?.recommended && <small>建议</small>}</button>)}</div></div>}
    {expanded && <TaskDetail task={task} project={project} />}
    <button className="expand-task" aria-expanded={expanded} onClick={toggleExpanded}>{expanded ? '收起详情' : '查看来源、完成依据和活动'}<Icon name="down" size={14} /></button>
  </article>;
}

function TaskRow({ task, workspace, expanded, setExpandedTasks }: {
  task: TaskItem; workspace: Workspace; expanded: boolean; setExpandedTasks: (update: string[] | ((items: string[]) => string[])) => void;
}) {
  const project = workspace.projects.find((item) => item.id === task.projectId);
  return <details className="task-row" open={expanded} onToggle={(event) => {
    const shouldOpen = event.currentTarget.open;
    setExpandedTasks((items) => shouldOpen ? (items.includes(task.id) ? items : [...items, task.id]) : items.filter((id) => id !== task.id));
  }}><summary><span className={`task-mark ${task.state}`} /><span className="task-main"><strong>{task.id} · {task.title}</strong><small>{task.summary}</small></span><span className="task-origin">{task.worker ?? project?.name ?? task.source}</span><span className="task-updated">{task.updated}</span><Icon name="down" size={14} /></summary>
    <div className="task-row-detail"><TaskDetail task={task} project={project} /></div>
  </details>;
}

function TaskDetail({ task, project }: { task: TaskItem; project?: Project }) {
  return <div className="task-detail"><dl><div><dt>来源</dt><dd>{task.source}</dd></div><div><dt>关联项目</dt><dd>{project?.name ?? '独立 Bot 交办'}</dd></div><div><dt>完成依据</dt><dd>{task.doneMeans}</dd></div>{task.worker && <div><dt>执行单元</dt><dd>{task.worker}</dd></div>}</dl><div className="task-activity"><span>活动时间线</span>{task.activity.map((line, index) => <small key={`${task.id}:${index}`}><i />{line}</small>)}</div></div>;
}

function Connectors({ bot, onUpdate }: { bot: Bot; onUpdate: (change: Partial<Bot>) => void }) {
  const [notice, setNotice] = useState('');
  function toggle(id: string) { onUpdate({ connectors: bot.connectors.map((item) => item.id === id ? { ...item, state: item.state === 'connected' ? 'off' : item.state === 'off' ? 'approval' : 'connected' } : item) }); }
  return <section className="subpage"><header className="subpage-heading"><div><p className="eyebrow">{bot.name} · 按 Bot 隔离</p><h2>连接器与范围</h2><p>连接器列出可访问的服务和数据范围。主脑会在每次任务开始前重新检查授权。</p></div><button className="button" onClick={() => setNotice('连接器商店属于规划入口。当前预览没有第三方授权或凭据配置。')}><Icon name="plus" size={15} />添加连接器</button></header>{notice && <p className="preview-notice">{notice}</p>}<div className="connector-grid">{bot.connectors.map((item) => <article className="connector-card" key={item.id}><div className="connector-card-head"><span className="connector-icon"><Icon name={item.title.includes('Git') ? 'project' : 'folder'} /></span><div><strong>{item.title}</strong><small>{item.description}</small></div><span className={`connector-state ${item.state}`}>{item.state === 'connected' ? '已登记' : item.state === 'approval' ? '待授权核对' : '未连接'}</span></div><div className="scope-row"><span>可见范围</span><strong>{item.scope}</strong></div><button className="button" onClick={() => toggle(item.id)}>{item.state === 'connected' ? '暂停预览状态' : item.state === 'approval' ? '标记为已登记' : '恢复预览状态'}</button></article>)}</div><p className="preview-caption">此页面不发起连接、不保存凭据，也不改变 forme 权限。</p></section>;
}

function Chats({ workspace, bot, onTask }: { workspace: Workspace; bot: Bot; onTask: (text: string, project: string | null) => void }) {
  const [chatId, setChatId] = useState(bot.chats[0]?.id ?? '');
  const [text, setText] = useState('');
  const [projectId, setProjectId] = useState('');
  const selected = bot.chats.find((item) => item.id === chatId);
  const projects = workspace.projects;
  return <section className="chat-workspace"><aside className="chat-history"><header><h2>Bot 对话</h2><span>{bot.chats.length}</span></header>{bot.chats.map((item) => <button className={chatId === item.id ? 'chat-history-item selected' : 'chat-history-item'} key={item.id} onClick={() => setChatId(item.id)}><Icon name="chat" size={15} /><span><strong>{item.title}</strong><small>{item.origin} · {item.updated}</small></span></button>)}</aside><div className="chat-main"><header><div><p className="eyebrow">{selected?.origin ?? '独立交办'}</p><h2>{selected?.title ?? '给 Bot 一项工作'}</h2></div><span className="preview-status">本地预览</span></header><div className="chat-messages">{selected ? <div className="chat-message"><span className="avatar bot-avatar"><Icon name="bot" size={15} /></span><p>{selected.excerpt}</p></div> : <div className="chat-empty"><Icon name="chat" size={24} /><strong>直接交办给 {bot.name}</strong><p>项目可以留空。主脑仍会统一检查工作范围和权限。</p></div>}</div><form className="bot-composer" onSubmit={(event) => { event.preventDefault(); if (text.trim()) { onTask(text, projectId || null); setText(''); } }}><label>关联项目（可选）<select value={projectId} onChange={(event) => setProjectId(event.target.value)}><option value="">不关联项目 · Bot 独立工作</option>{projects.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label><label>交办内容<textarea value={text} rows={3} onChange={(event) => setText(event.target.value)} placeholder="说明这次要完成什么…" /></label><div className="composer-footer"><span>提交只登记本地预览交办</span><button className="button primary" disabled={!text.trim()}><Icon name="send" size={15} />提交</button></div></form></div></section>;
}

function Files({ bot }: { bot: Bot }) {
  const [selected, setSelected] = useState(bot.files[0]?.name ?? '');
  const file = bot.files.find((item) => item.name === selected) ?? bot.files[0];
  if (!file) return <EmptyHint title="Bot 还没有角色文件" body="角色与记忆文件按当前授权范围配置。" />;
  return <section className="files-browser"><aside><header><h2>Bot 文件</h2><span>{bot.files.length}</span></header>{bot.files.map((item) => <button className={item.name === file.name ? 'file-row selected' : 'file-row'} key={item.name} onClick={() => setSelected(item.name)}><Icon name="file" size={15} /><span><strong>{item.name}</strong><small>{item.kind}</small></span></button>)}</aside><article className="file-preview"><header><div><p className="eyebrow">{file.kind} · 预览</p><h2>{file.name}</h2></div><span className="preview-status">只读示例</span></header><p>{file.body}</p><div className="scope-warning"><Icon name="shield" size={16} /><span><strong>文件内容不授予权限</strong><small>Bot 运行时由主脑按工作区范围装配材料。</small></span></div></article></section>;
}

function Settings({ bot, onUpdate }: { bot: Bot; onUpdate: (change: Partial<Bot>) => void }) {
  const [saved, setSaved] = useState(false);
  function save(change: Partial<Bot>) { onUpdate(change); setSaved(true); }
  return <section className="settings-page"><header className="subpage-heading"><div><p className="eyebrow">Bot 定义</p><h2>角色与执行配置</h2><p>执行器、位置和权限上限都需主脑根据本次任务重新核对。</p></div><span className="preview-status">本地预览字段</span></header>{saved && <p className="preview-notice">字段已更新到浏览器预览状态，没有写入正式配置。</p>}<div className="settings-card"><div className="settings-grid"><label>Bot 名称<input value={bot.name} onChange={(event) => save({ name: event.target.value })} /></label><label>执行器<select value={bot.executor} onChange={(event) => save({ executor: event.target.value as Bot['executor'] })}><option>Codex</option><option>Claude Code</option><option>forme 主脑</option></select></label><label>运行位置<input value={bot.machine} onChange={(event) => save({ machine: event.target.value })} /></label><label>授权上限<input value={bot.permission} onChange={(event) => save({ permission: event.target.value })} /></label><label className="wide-field">主要职责<textarea rows={2} value={bot.purpose} onChange={(event) => save({ purpose: event.target.value })} /></label><label className="wide-field">角色设定（Soul）<textarea rows={4} value={bot.soul} onChange={(event) => save({ soul: event.target.value })} /></label></div><p className="settings-invariant"><Icon name="shield" size={15} />配置文件可描述角色，但不能改变 forme 的主脑权限或稳定记忆。</p></div></section>;
}

function ProjectPage({ workspace, project, onOpenBot, onReply, replies }: { workspace: Workspace; project: Project; onOpenBot: (id: string) => void; onReply: (text: string) => void; replies: LocalReply[] }) {
  const [message, setMessage] = useState('');
  const relatedTasks = workspace.bots.flatMap((bot) => bot.tasks.filter((task) => task.projectId === project.id).map((task) => ({ ...task, botName: bot.name, executor: bot.executor })));
  return <section className="project-page"><header className="project-heading"><div><p className="eyebrow">目标工作区 / {workspace.name} · 项目交付</p><h1>{project.name}</h1><p>{project.goal}</p></div><span className="project-state-pill">{project.state} · {project.progress}%</span></header><div className="project-overview"><div><p className="eyebrow">当前阶段</p><h2>{project.stage}</h2><div className="progress-track"><span style={{ width: `${project.progress}%` }} /></div></div><div><p className="eyebrow">完成依据</p><p>{project.evidence}</p></div></div><section className="panel-section"><SectionHeader title="关联 Bot 工作" subtitle="项目和 Bot 可独立运行，也可以在交付时关联。" count={relatedTasks.length} icon="bot" />{relatedTasks.length ? <div className="task-list">{relatedTasks.map((task) => <button className="project-task" key={`${task.botName}:${task.id}`} onClick={() => onOpenBot(workspace.bots.find((bot) => bot.name === task.botName)?.id ?? '')}><span className={`task-mark ${task.state}`} /><span><strong>{task.id} · {task.title}</strong><small>{task.botName} · {task.summary}</small></span><span>{statusLabel(task.state)}</span><Icon name="chevron" size={15} /></button>)}</div> : <EmptyHint title="此项目当前没有关联 Bot 工作" body="项目可以独立接收回复，也可以在需要时交给工作区中的 Bot。" />}</section><section className="project-chat"><div className="section-heading"><div><h2>项目对话</h2><p>回复项目时记录在交付上下文中。</p></div><span className="preview-status">项目可独立工作</span></div>{replies.map((reply) => <div className="project-reply" key={reply.id}><strong>你 · {reply.scope}</strong><p>{reply.body}</p></div>)}<form onSubmit={(event) => { event.preventDefault(); if (message.trim()) { onReply(message); setMessage(''); } }}><textarea rows={3} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="在项目里回复或补充交付信息…" /><div className="composer-footer"><span>本地预览，不会触发真实运行</span><button className="button primary" disabled={!message.trim()}><Icon name="send" size={15} />回复项目</button></div></form></section></section>;
}

function InboxPage({ items, onOpen }: { items: Array<{ workspace: Workspace; bot: Bot; task: TaskItem }>; onOpen: (workspaceId: string, botId: string, taskId: string) => void }) {
  return <section className="inbox-page"><header className="page-heading"><div><p className="eyebrow">跨工作区 · 统一主脑处置</p><h1>收件箱</h1><p>待决事项来自 Bot 和项目，打开后返回原工作现场。</p></div></header>{items.length ? <div className="inbox-list">{items.map(({ workspace, bot, task }) => <button key={`${workspace.id}:${bot.id}:${task.id}`} className="inbox-item" onClick={() => onOpen(workspace.id, bot.id, task.id)}><span className="inbox-badge"><Icon name="inbox" size={16} /></span><span className="inbox-item-copy"><strong>{task.title}</strong><small>{workspace.name} · {bot.name} · {task.updated}</small><p>{task.question?.prompt ?? task.summary}</p></span><Icon name="chevron" size={15} /></button>)}</div> : <EmptyHint title="没有待决事项" body="主脑需要你判断范围、资料或下一步时，会在这里集中呈现。" />}</section>;
}

function BrainWorkspace({ workspaces, onSelect }: { workspaces: Workspace[]; onSelect: (id: string) => void }) {
  return <section className="brain-workspace"><p className="eyebrow">唯一的认知与协调入口</p><h1>主脑</h1><p>从目标开始。主脑先梳理工作区、Bot、项目、工作流和授权提议，再由你审阅。</p><div className="brain-workspace-grid">{workspaces.map((workspace) => <button className="overview-card" key={workspace.id} onClick={() => onSelect(workspace.id)}><span className="scope-badge">{workspace.mode}</span><strong>{workspace.name}</strong><p>{workspace.goal}</p><span className="overview-card-bottom">{workspace.bots.length} 个 Bot · {workspace.projects.length} 个项目<Icon name="chevron" size={15} /></span></button>)}</div><div className="brain-rules"><Icon name="shield" size={17} /><span><strong>主脑优先</strong><small>Bot 是执行角色，不拥有独立的长期认知或越权能力。</small></span></div></section>;
}

function BrainPanel({ context, turns, input, setInput, send, onClose }: { context: string; turns: BrainTurn[]; input: string; setInput: (value: string) => void; send: (event: FormEvent) => void; onClose: () => void }) {
  return <aside className="brain-panel" aria-label="主脑对话"><header><span className="brain-icon"><Icon name="brain" /></span><div><strong>主脑</strong><small>{context} · 全局规划</small></div><span className="resident-label">常驻</span><button className="brain-close" aria-label="收起主脑" onClick={onClose}><Icon name="close" size={15} /></button></header><div className="brain-context"><span className="scope-badge"><Icon name="layers" size={13} />当前范围 · {context}</span><p>我会在这个上下文中帮你拆解目标、调度 Bot 并跟踪项目。需要你判断的事项会回到收件箱。</p></div><div className="brain-transcript">{turns.length === 0 ? <div className="brain-welcome"><strong>你想推进什么？</strong><p>可以问我这个 Bot 在做什么，或交代一项工作。</p><button onClick={() => setInput('概括这个 Bot 现在在推进的工作，并指出需要我决定的事项。')}>查看当前进展<Icon name="chevron" size={14} /></button><button onClick={() => setInput('检查这个项目的目标、完成依据和当前阻塞项。')}>检查项目状态<Icon name="chevron" size={14} /></button></div> : turns.map((turn) => <article className="brain-turn" key={turn.id}><p className="owner-speech">{turn.question}</p><p className="brain-speech">{turn.answer}</p></article>)}</div><form className="brain-composer" onSubmit={send}><textarea rows={3} value={input} onChange={(event) => setInput(event.target.value)} placeholder="告诉主脑你的目标或决定…"/><div><span><Icon name="shield" size={13} />对话保留在主脑上下文</span><button disabled={!input.trim()} aria-label="发送给主脑"><Icon name="send" size={17} /></button></div></form><footer><i />主脑窗口始终拥有最高协调优先级</footer></aside>;
}

function Metric({ icon, label, value, alert = false }: { icon: string; label: string; value: number; alert?: boolean }) { return <div className={alert && value > 0 ? 'metric alert' : 'metric'}><Icon name={icon} size={16} /><span>{label}</span><strong>{value}</strong></div>; }
function SectionHeader({ title, subtitle, count, icon }: { title: string; subtitle?: string; count: number; icon?: string }) { return <div className="section-heading"><div><h2>{icon && <Icon name={icon} size={16} />}{title}</h2>{subtitle && <p>{subtitle}</p>}</div><span>{count}</span></div>; }
function ProjectRow({ project, onClick }: { project: Project; onClick: () => void }) { const state = project.state === '等待确认' ? 'waiting' : project.state === '已完成' ? 'closed' : 'in-progress'; return <button className="project-row" onClick={onClick}><span className={`task-mark ${state}`}/><span className="project-copy"><strong>{project.name}</strong><small>{project.stage} · {project.bots.length} 个 Bot</small></span><span className="project-progress"><span style={{ width: `${project.progress}%` }}/></span><strong>{project.progress}%</strong><Icon name="chevron" size={15}/></button>; }
function EmptyHint({ title, body }: { title: string; body: string }) { return <div className="empty-hint"><strong>{title}</strong><p>{body}</p></div>; }

function stateIcon(state: TaskItem['state']) { return ({ 'needs-you': 'inbox', 'in-progress': 'activity', waiting: 'pause', planned: 'calendar', closed: 'check' })[state]; }

export default App;
