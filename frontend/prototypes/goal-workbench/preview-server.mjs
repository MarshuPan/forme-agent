// Local UI review only. No production credentials, model calls or disk writes.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const v = { schema_version: 1 };
let port = Number(process.env.FORME_PREVIEW_PORT ?? 4210);
const workspace = 'studio';
const composerModels = [
  {...v,profile:'preview-main',vision_binding:'sha256:'+'a'.repeat(64),name:'GPT-5.4',actual:'preview:gpt-5.4',context_window:128000,preferred:true,efforts:['low','medium','high','xhigh'],fast:true},
  {...v,profile:'preview-small',name:'GPT-5 mini',actual:'preview:gpt-5-mini',context_window:128000,preferred:false,efforts:['low','medium','high'],fast:true},
  {...v,profile:'preview-local',name:'本地模型',actual:'preview:local',context_window:32768,preferred:false,efforts:[],fast:false},
];
const role = (name, duty) => ({ ...v, name, duty });
const team = [role('选题编辑', '筛选一手信息，整理读者感兴趣的问题。'), role('专栏作者', '按选题写出初稿，标注引用出处。'), role('审校', '核对事实、数字和引文，列出待确认项。')];
team[0].controls = { ...v, paused: false, action_limit: 3, deliverable: '列出三个选题，每条附一手来源、目标读者和待核实的问题。' };
team[0].controls.profile = { ...v, soul: '保持好奇，也保留怀疑。读者的实际困惑比热度更重要。', preferences: '先给结论，再列原始出处。把尚未核实的说法单独列出来。' };
team[2].controls = { ...v, paused: true, action_limit: 0, deliverable: '逐项报告待核实的引文。' };
const projects = Object.fromEntries([['weekly', '每周产品观察'], ['interview', '独立开发者访谈'], ['puzzle', '益智小游戏'], ['board', '双人棋盘']].map(([name, summary]) => {
  const reference = 'project:' + name;
  return [reference, { ...v, workspace, reference, summary, scope:workspace+'/'+name, deadline: name==='weekly'? Date.now()+86400000:null,
    signature: { partition: 'Whole', extent: 'Single', verification: 'IndependentReview' },
    cadence_ms: 3600000, model: 'preview', budget_units: 16, node_units: 2, capabilities: [] }];
}));
const status = Object.keys(projects).map((project, i) => ({ ...v, project, workspace, supervision: { enabled: true, version: 1 },
  active_routes: [], review: i ? 'NotDue' : 'Due', evidence: [], reasons: [] }));
const goal = (id, name, goal, workflow, bots, refs) => ({ ...v, id, revision: 1, workspace, name, goal, workflow, bots, projects: refs.map((ref) => 'project:' + ref) });
const flow = '周一选题，周三交初稿，周五发布。每篇至少核对两条原始来源，发布前由我确认。';
const goals = [
  goal('studio', '自媒体工作室', '每周发布两篇原创内容，持续跟踪独立开发者和小团队。', flow, team, ['weekly', 'interview']),
  goal('dev', '小游戏产研', '把十分钟内能上手的玩法做成可测试的原型。', '提出假设，做出原型，再用五次试玩验证。', [], ['puzzle', 'board']),
  goal('writing', '写作', '从日常笔记里提炼主题，每月完成一篇长文。', '先写提纲，确认后写初稿。', [role('编辑', '检查论点与段落之间的关系。')], []),
  goal('notes', '知识库维护', '整理阅读笔记，补充来源和双向链接。', '先列出重复内容，经确认后合并。', [role('资料员', '整理来源与主题标签。'), role('校对', '检查过期引用。')], []),
];
const sampleSession = 'session:sha256:' + '4'.repeat(64);
const sessions = ['本周选题与采访提纲', '小游戏试玩反馈', '整理十一月阅读笔记'].map((title, index) => ({ ...v, session: index ? 'demo'+index : sampleSession, workspace, title, updated_at: Date.now(), archived: false }));
const runs = [];
const assignments = [];
const saved = new Map();
const turns = new Map();
const transcripts = new Map();
const previews = new Map();
const listeners = new Map();
function subscribe(run, events, after, res) {
  res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Forme-Stream':'1'});
  const readers = listeners.get(run) ?? new Set();
  listeners.set(run, readers);
  let previous;
  const update = () => {
    for (const event of events.slice(after)) {
      if (!event) continue;
      res.write('id: '+run+'|'+event.stream_seq+'\nevent: forme-event\ndata: '+JSON.stringify(event)+'\n\n');
      after = event.stream_seq;
    }
    const text = previews.get(run) ?? null;
    if (previous !== text) {
      if (previous && text?.startsWith(previous)) {
        res.write('event: forme-text\ndata: '+JSON.stringify({...v,run,delta:text.slice(previous.length)})+'\n\n');
      } else {
        res.write('event: forme-preview\ndata: '+JSON.stringify({...v,run,text})+'\n\n');
      }
      previous = text;
    }
    if (runs.find(item=>item.run===run)?.status !== 'Running') res.end();
  };
  res.on('close',()=>{ readers.delete(update); if (!readers.size) listeners.delete(run); });
  readers.add(update);
  update();
}
const adjustments = new Map();
const nextTurns = new Map();
const withdrawn = new Set();
function startExample(run, answer, options) {
  const profile=composerModels.find(m=>m.profile===options?.model)??composerModels[0];
  const entry = runs.find(item=>item.run===run);
  const events=[turns.get(run)];
  transcripts.set(run,events);
  entry.status='Running';
  const shell={intent_id:'test',backend:'Shell',scope:entry.workspace};
  function emit(kind,body) {
    const seq=events.length+1;
    events.push({...v,run_id:run,stream_seq:seq,event_id:run+'-'+seq,kind,ts_unix_ms:Date.now(),payload:{[kind]:body}});
    entry.last_stream_seq=seq;
  }
  const timer=setInterval(()=>{
    if(entry.status!=='Running') {
      if(entry.status==='Aborted') emit('RunAborted',{stop_reason:'cancelled'});
      previews.delete(run);clearInterval(timer);
      listeners.get(run)?.forEach(update=>update());
      return;
    }
    const adjustment=adjustments.get(run);
    if (adjustment?.state==='accepted') {
      const {command}=adjustment;
      adjustment.state='applied';
      emit('CommunicationEventReceived',{carrier:'applied',channel_adapter:'forme:turn-input',participant:command,scope:entry.session});
      answer='**已按补充要求调整示例任务。**\n\n这是本机预览，没有调用模型或执行命令。';
      previews.delete(run);
    }
    switch(events.filter(e=>e.kind!=='CommunicationEventReceived').length) {
      case 1:emit('SessionBound',{workspace:entry.workspace});break;
      case 2:emit('ToolCallProposed',{tool:'读取项目配置',args:{}});break;
      case 3:emit('ActionPlanned',{...shell,intent_id:'read',backend:'File'});break;
      case 4:emit('ActionStarted',{...shell,intent_id:'read',backend:'File'});break;
      case 5:emit('ActionCompleted',{intent_id:'read',result_ref:'package.json'});break;
      case 6:emit('ToolCallProposed',{tool:'运行测试',args:{command:'npm test'}});break;
      case 7:emit('ActionPlanned',shell);emit('ActionStarted',shell);break;
      case 9:emit('ActionOutputDelta',{...shell,delta:'> workspace@1.0 test\n> node --test\n\n',truncated:false});break;
      case 10:emit('ActionOutputDelta',{...shell,delta:'\x1b[32m✓\x1b[0m 创建工作区\n✓ 重新打开对话\n',truncated:false});break;
      case 11:emit('ActionOutputDelta',{...shell,delta:'✓ 还原历史消息\n\n3 passed, 0 failed\n',truncated:false});break;
      case 12:emit('ActionCompleted',{intent_id:'test',result_ref:'示例进程退出码 0'});break;
      default:{
        const at=(previews.get(run)??'').length;
        if(at<answer.length){previews.set(run,answer.slice(0,at+7));break;}
        previews.delete(run);answers.set(run,answer);
        emit('ModelCallFinished',{model_profile:profile.actual,usage:{input_tokens:4062,output_tokens:186},finish_reason:'Stop'});
        emit('RunComplete',{stop_reason:'final_output'});entry.status='Complete';clearInterval(timer);
      }
    }
    listeners.get(run)?.forEach(update=>update());
  },370);
}
const answers = new Map();
const remoteRun = 'preview-remote';
const intent = 'demo-archive', lease = 'demo-lease', scope = workspace;
const remoteEvents = [];
function appendRemote(kind, value) {
  const seq = remoteEvents.length + 1;
  remoteEvents.push({ ...v, run_id: remoteRun, kind, event_id: 'remote-' + seq,
    stream_seq: seq, ts_unix_ms: Date.now(), payload: { [kind]: value } });
}
appendRemote('RunAccepted', { source: 'UserTurn', session_ref: sampleSession, input_ref: '示例 · 存档' });
appendRemote('SessionBound', { workspace });
appendRemote('ActionPlanned', { backend:'Remote', intent_id:intent, scope, plan_digest:'demo-plan', remote_placement:'示例资料库' });
appendRemote('ApprovalRequested', { approval_id:'demo-a', scope, plan_digest:'demo-plan', requested_permissions:['archive.write'] });
appendRemote('ApprovalResolved', { approval_id:'demo-a', outcome:'Granted' });
appendRemote('ActionStarted', { backend:'Remote', scope, intent_id:intent, remote_lease:lease });
appendRemote('ActionOutcomeUnknown', { intent_id:intent, remote_lease:lease, probe_hint:'等待示例资料库回执' });
appendRemote('RunWaiting', { wait_reason:'remote_outcome_unknown' });
const remote = { ...v, run:remoteRun, session:sampleSession, workspace, source:'UserTurn',
  status:'Waiting', last_stream_seq:remoteEvents.length };
runs.push(remote);
const sampleRun = 'preview-editorial';
const sampleTitle = '示例 · 复核本周候选选题';
const sample = [
  ['RunAccepted', { source: 'UserTurn', session_ref: sampleSession, input_ref: sampleTitle }],
  ['SessionBound', { workspace }],
  ['SkillBodyLoaded', { skill: 'source-review' }],
  ['ToolCallProposed', { tool: 'read_index' }],
  ['ToolPolicyEvaluated', { decision: 'Ask' }],
  ['ApprovalRequested', { approval_id: 'review-01', scope: workspace, plan_digest: 'demo-index-01', requested_permissions: ['index.read'] }],
  ['ApprovalResolved', { approval_id: 'review-01', outcome: 'Granted' }],
  ['ActionPlanned', { backend: 'Mcp', intent_id: 'read-01', scope: workspace, approval_ref: 'review-01', plan_digest: 'demo-index-01' }],
  ['ActionStarted', { backend: 'Mcp', intent_id: 'read-01' }],
  ['ActionCompleted', { intent_id: 'read-01', result_ref: '示例索引 · 3 条' }],
  ['ToolCallProposed', { tool: 'send_digest' }],
  ['ToolPolicyEvaluated', { decision: 'Deny' }],
  ['ActionDenied', { intent_id: 'send-02' }],
].map(([kind, value], i) => ({ ...v, run_id: sampleRun, kind, event_id: 'preview-event-' + i,
  stream_seq: i + 1, ts_unix_ms: Date.now() + i, payload: { [kind]: value } }));
sessions[0].title = sampleTitle;
runs.push({ ...v, run: sampleRun, session: sampleSession, workspace, source: 'UserTurn', status: 'Complete', last_stream_seq: sample.length });
assignments.push({ ...v, session: sampleSession, workspace, target: { ...v, id: 'studio', revision: 1, bot: '选题编辑',
  project: 'project:weekly' }, submitted: true, run: sampleRun });
answers.set(sampleRun, '示例记录中，索引读取获得批准，摘要外发被拒绝。演示环境没有执行实际动作。');
const config = { ...v, owner: 'demo', active_revision: 2, pending_restart: false, configured: true };
const jobs = [];
function demoPlan(command, session, revision, at, kind, note, scope, complete = false, series) {
  const envelope = { ...v, scope, budget: 'units:0', approval_rule: 'Deny',
    capability: { ...v, permissions: [], capabilities: [] } };
  const run = complete ? 'preview-scheduled-review' : null;
  jobs.push({ ...v, intention: { ...v, id: command, state: complete ? 'Done' : 'Pending', trigger: { At: at },
    seed: JSON.stringify({ ...v, revision, kind, note, series }), expires_at: at + 3600000 },
    binding: { ...v, session, budget: 'units:0', envelope }, run, lease_until: null,
    run_status: complete ? 'Complete' : null, manual_review: false });
  if (run) {
    turns.set(run, { ...v, event_id: 'scheduled-' + run, kind: 'RunAccepted', stream_seq: 1, run_id: run, ts_unix_ms: at,
      payload: { RunAccepted: { source: 'Schedule', session_ref: session, input_ref: note } } });
    runs.push({ ...v, run, session, workspace: scope, source: 'Schedule', status: 'Complete', last_stream_seq: 1 });
    answers.set(run, '示例复盘\n三个候选选题中，两条已有一手资料，第三条仍缺原始出处。建议优先核对访谈记录，再决定发布日期。');
  }
}
const firstReview = Math.floor((Date.now() - 7200000) / 60000) * 60000;
const dates = [0,1,2,3].map((week) => {
  const date = new Date(firstReview);
  date.setDate(date.getDate() + 7 * week);
  return date;
});
const weekly = { ...v, id: 'bot-plan:weekly', cadence: 'Weekly', times: dates.map(Number),
  offsets: dates.map((date) => -date.getTimezoneOffset()) };
weekly.times.forEach((at, index) => demoPlan(weekly.id + '-' + (index + 1), sampleSession, 1, at, 'Review',
  '示例 · 本周选题的依据是否充分？', workspace, index === 0, weekly));
demoPlan('bot-plan:later', sampleSession, 1, Date.now() + 86400000, 'Memory', '示例 · 归纳本周编辑规范的候选条目', workspace);
const shared = { ...config, sources: [], sources_available: true };
const skill = { ...v, id: 'source-review', summary: '核对引用、发布日期与原始来源', scope: workspace,
  version: 1, body: '仅用于预览', enabled: true, trust: 'owner_input' };
const api = {
  'brain/runtime/doctor':{...v,checks:[],blocking:false,digest:'preview'},
  'desktop/settings':{...config,available:false,available_scope:null,available_surfaces:[],
    computer:{...v,enabled:false,scope:workspace,surface_refs:[]}},
  'product/mcp/programs':{...v,installation_ref:'preview',owner_ref:'demo',authority_epoch:1,revision:2,choices:[],programs:[]},
  'product/release-recovery/operations':{...v,product_revision:2,owner:'demo',operations:[]},
  'product/legacy-release-recovery/operations':{...v,product_revision:2,owner:'demo',operations:[]},
  'product/maintenance':{...v,product_revision:2,owner:'demo',operations:[],
    host:{...v,product_state:'ready',core_health:'ready',active_release:'本机预览',allowed_operations:[]}},
  'product/config': { ...config, schema_version: 2, install_ref: 'preview', acknowledged_revision: 2, models: [],
    brain: { ...v, default_workspace: workspace, model_routing: { ...v, foreground: null, cognition: null } },
    brain_source: 'managed_configuration', capabilities: { ...v, skills: [skill, { ...skill, id: 'interview-outline',
      enabled: false, summary: '整理访谈提纲与追问' }] }, capabilities_source: 'managed_configuration', issue_refs: [],
    network: { ...v, bind: '127.0.0.1:' + port, allowed_hosts: [], tls: null, firewall: null },
    network_active: true, network_source: 'installation_template',
    proxy: { ...v, mode: 'direct', endpoint_configured: false }, proxy_source: 'installation_template',
    availability: { ...v, features: ['models','skills','mcp','plugins','packages','channels','proxy','network']
      .map((feature) => ({ ...v, feature, state: 'configurable', reason: null })) } },
  'product/mcp/settings': { ...config, available: true, mcp_servers: [{ ...v, server_ref: 'editorial-index',
    program_ref: 'preview', scope: workspace, enabled: true, trust: 'owner_input', timeout: 5000, output_budget: 4096,
    allowlist: { ...v, tools: ['read_index', 'search_sources'], resources: [] } }] },
  'product/plugin/settings': { ...shared, pending_restart: true, plugins: [{ ...v, plugin_ref: 'citation-check',
    source_ref: 'preview', expected_source_digest: 'sha256:' + '0'.repeat(64), scope: workspace, enabled: true, trust: 'owner_input' }] },
  'product/channel/settings': { ...shared, channels: [{ ...v, channel_ref: 'drafts', connector_ref: 'editorial-mailbox',
    adapter_ref: 'text', scope: workspace, enabled: false, participant_binding: 'demo', credential_ref: null }] },
  'bootstrap/status': { ...v, claimed: true }, 'auth/session': { ...v, csrf: 'preview', session: { account_ref: 'demo', login_name: 'Shu · 演示' } },
  'product/status': { ...v, install_id_safe_ref:'preview', product_state:'ready', core_health:'ready', active_release:'本机预览', active_config_revision:2, acknowledged_config_revision:2, issue_refs:[], allowed_operations:[] }, 'brain/runtime/readiness': { ...v, state: 'ready' },
  'brain/runtime/manifest': { ...v, workspace, agent_profile: 'preview', model_profiles: composerModels.map(m=>m.profile), composer_models: composerModels, service_states: [] },
  'sessions': { ...v, sessions }, 'workbench/assignments': { ...v, assignments }, 'brain/runs': runs, 'brain/jobs': jobs, 'brain/projects': { ...v, projects, routes: {}, revision: 2 },
  'brain/projects/status': { ...v, workspaces: [workspace,'research'], projects: status, revision: 2 }, 'workbench/goals': { ...v, goals },
};
const candidate = { ...v, id: 'source-check', kind: 'Candidate', run: sampleRun, event: 'preview-event-9', stream_seq: 10,
  at: Date.now(), scope: workspace, state: 'Candidate', summary: '示例 · 编辑选题卡片时，应单独列出未核实的原始出处。',
  evidence: ['示例索引 · 3 条'], evidence_count: 1, derived: [], derived_count: 0, reviews: ['Promote','Reject','Downgrade'] };
const files = new Map();
const candidates = [candidate];
const preferences={...v,revision:0,pinned:[],favorites:[],model:null,effort:null};
const preferenceKeys=new Map();
let charter = { ...v, workspace, version: 1, goals: [], constraints: ['max-nodes:8','queue:2:32','priority:4:project:interview'],
  prohibitions:['deny-capability:send_digest'], done_contract:null, review_cadence:3600000,actor:'Owner',digest:'sha256:'+'b'.repeat(64) };
function storeFile(session, file_name, media_type, bytes) {
  const content_digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const item = { ...v, content_ref: 'content:sha256:' + createHash('sha256').update(crypto.randomUUID()).digest('hex'), bytes: bytes.length,
    scope: 'workbench-artifact:' + session, file_name, media_type, content_digest };
  files.set(item.content_ref, { item, bytes, session });
  return item;
}
storeFile(sampleSession,'选题核对清单.txt','text/plain',Buffer.from('示例资料\n核对访谈日期、原始出处和引用范围。'));
export const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('Cache-Control','no-store');
  try {
    if (req.headers.host !== '127.0.0.1:' + port || (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:' + port)) { res.writeHead(403).end(); return; }
    if (/^\/(?:assets\/(?:[A-Za-z0-9_-]+\.(?:js|css|wasm)|(?:chi_sim|eng)\.traineddata-[A-Za-z0-9_-]+\.gz)|forme-logo\.png|index\.html)?$/.test(pathname)) {
      const path = pathname === '/' ? '/index.html' : pathname;
      res.setHeader('Content-Type', ({wasm:'application/wasm',gz:'application/gzip',js:'text/javascript;charset=utf-8',css:'text/css;charset=utf-8',png:'image/png',html:'text/html;charset=utf-8'})[path.split('.').pop()]);
      return res.end(await readFile(new URL('../../dist' + path, import.meta.url)));
    }
    const path = decodeURIComponent(pathname.replace(/^\/api\/v1\//, ''));
    let text = '';
    req.setEncoding('utf8');
    for await (const chunk of req) { text += chunk; if (text.length > (path === 'brain/artifacts/upload' ? 8500000 : 100000)) throw Error(); }
    const body = text ? JSON.parse(text) : {};
    res.setHeader('Content-Type','application/json');
    const reply = (value) => res.end(JSON.stringify(value));
    if (path==='workbench/preferences') {
      if (req.method==='GET') return reply(preferences);
      const {command,revision,change}=body;
      if(req.method!=='PUT'||!command||command!==req.headers['idempotency-key']||!change) return res.writeHead(400).end();
      if(preferenceKeys.has(command))return preferenceKeys.get(command)===text?reply(preferences):res.writeHead(409).end();
      if(revision!==preferences.revision)return res.writeHead(409).end();
      if(change.kind==='model')Object.assign(preferences,{model:change.model,effort:change.effort});
      else {
        if(!sessions.some(s=>s.session===change.session))return res.writeHead(400).end();
        const field=change.kind==='pin'?'pinned':'favorites';
        preferences[field]=preferences[field].filter(id=>id!==change.session);
        if(change.enabled)preferences[field].unshift(change.session);
      }
      preferenceKeys.set(command,text);preferences.revision++;
      return reply(preferences);
    }
    if(path==='data/query' && (body.query?.Catalog || body.query?.Operations)) {
      const page={...v,digest:'preview',total:0,next_offset:null};
      return reply(body.query.Catalog ? {...page,kind:'Catalog',version:1,pending_cleanup:false,subjects:[]} :
        {...page,kind:'Operations',operations:[]});
    }
    if (path === 'brain/workbench/bot-plans' && req.method === 'POST') {
      const { command, session, revision, at, kind, note } = body;
      const item = assignments.find((a) => a.session === session);
      const goal = goals.find((g) => g.id === item?.target.id && g.revision === revision);
      const role = goal?.bots.find((r) => r.name === item.target.bot);
      if (!role || role.controls?.paused || role.since_revision > item.target.revision || at <= Date.now() ||
          !sessions.some((s) => s.session === session && !s.archived)) return res.writeHead(409).end();
      if (saved.has(command)) return saved.get(command).text === text ? reply(command) : res.writeHead(409).end();
      if (jobs.some((j) => j.intention.id === command)) return res.writeHead(409).end();
      demoPlan(command, session, revision, at, kind, note, item.workspace, false, body.series);
      saved.set(command, { text, value: command });
      return reply(command);
    }
    if (path.startsWith('brain/jobs/') && path.endsWith('/cancel') && req.method === 'POST') {
      const job = jobs.find((j) => j.intention.id === path.split('/')[2]);
      if (!job || job.intention.state !== 'Pending') return res.writeHead(409).end();
      job.intention.state = 'Cancelled';
      return res.writeHead(204).end();
    }
    if (path === 'workbench/goals' && req.method === 'PUT') {
      const current = goals.find((g) => g.id === body.goal.id);
      if (body.goal.revision !== (current?.revision ?? 0)) { res.writeHead(409).end(); return; }
      const updated = { ...body.goal, revision: body.goal.revision + 1 };
      for (const role of updated.bots) {
        const old = current?.bots.find((b) => b.name === role.name);
        role.since_revision = old ? old.since_revision ?? 1 : updated.revision;
      }
      if (current) Object.assign(current, updated); else goals.push(updated);
      return reply({ ...v, command: body.command, id: updated.id, revision: updated.revision });
    }
    if (path === 'workbench/assignments' && req.method === 'POST') {
      const {session: command,target}=body;
      if (saved.has(command.command)) {
        const prior = saved.get(command.command);
        if (prior.text !== text) return res.writeHead(409).end();
        return reply(prior.value);
      }
      const current = goals.find((g) => g.id === target.id && g.workspace === command.workspace && g.revision === target.revision);
      if (!current || (target.bot && !current.bots.some((b) => b.name === target.bot && !b.controls?.paused)) ||
        (target.project && !current.projects.includes(target.project))) return res.writeHead(409).end();
      const role = current.bots.find(b=>b.name===target.bot);
      const nonce = createHash('sha256').update(command.command).digest('hex');
      const key = role && createHash('sha256').update(JSON.stringify([current.workspace,current.id,role.name,String(role.since_revision ?? 1)])).digest('hex');
      const value={...v, session:key?'session:bot-v1:'+key+':'+nonce:'session:sha256:'+nonce,workspace:command.workspace,title:command.title,updated_at:Date.now(),archived:false};
      sessions.unshift(value);
      assignments.unshift({...v,session:value.session,workspace:value.workspace,target,submitted:false,run:null});
      saved.set(command.command,{text,value:structuredClone(value)});
      return reply(value);
    }
    if (path.startsWith('sessions/') && path.endsWith('/next')) {
      const session = path.split('/')[1];
      const entry=nextTurns.get(session);
      if (req.method==='GET') return reply({...v,draft:entry?.draft??null,bound:false});
      if (req.method==='PUT') {
        const current=sessions.find(s=>s.session===session);
        if(!current || current.archived || current.updated_at!==body.revision ||
            body.session!==session || (entry && entry.text!==text) || withdrawn.has(body.key) ||
            runs.filter(r=>r.session===session).at(-1)?.run!==body.run) return res.writeHead(409).end();
        if(!entry){
          nextTurns.set(session,{draft:body,text});
          setTimeout(()=>{if(nextTurns.get(session)?.draft.key===body.key) nextTurns.delete(session);},1800000).unref();
        }
      } else if (req.method==='POST') {
        if (!withdrawn.has(body.key) && entry?.draft.key!==body.key) return res.writeHead(409).end();
        if (entry?.draft.key===body.key) nextTurns.delete(session);
        withdrawn.add(body.key);
      } else return res.writeHead(405).end();
      return reply({...v,key:body.key});
    }
    if (path.startsWith('sessions/') && req.method === 'PUT') {
      const value=sessions.find((s)=>s.session===body.session);
      if (!value || value.updated_at!==body.expected_updated_at) return res.writeHead(409).end();
      if (body.mutation.operation==='archive') value.archived=body.mutation.archived;
      else if (body.mutation.operation==='rename') value.title=body.mutation.title;
      else return res.writeHead(409).end();
      value.updated_at=Date.now();
      return reply(value);
    }
    if (path === 'sessions' && req.method === 'POST') {
      sessions.unshift({ ...v, session: crypto.randomUUID(), workspace: body.workspace, title: body.title, updated_at: Date.now(), archived: false });
      return reply(sessions[0]);
    }
    if (path === 'brain/runs' && req.method === 'POST') {
      const existing = saved.get(body.idempotency_key);
      if (existing) return existing.text === text ? reply(existing.value) : res.writeHead(409).end();
      if(body.idempotency_key?.startsWith('queued:')){
        const item=nextTurns.get(body.session)?.draft;
        const parent=runs.filter(r=>r.session===body.session).at(-1);
        if (!item || item.key!==body.idempotency_key || item.text!==body.input || item.profile!==body.agent_profile || JSON.stringify(item.composer)!==JSON.stringify(body.composer) ||
            item.run!==parent?.run || parent.status!=='Complete' || sessions.find(s=>s.session===body.session)?.updated_at!==item.revision)
          return res.writeHead(409).end();
        nextTurns.delete(body.session);
      }
      const target = assignments.find((a) => a.session === body.session)?.target;
      if (target) {
        const current = goals.find((g) => g.id === target.id);
        const role = current?.bots.find((b) => b.name === target.bot);
        const limit = role?.controls?.action_limit;
        if ((target.bot && (!role || role.controls?.paused || role.since_revision > target.revision)) ||
          (target.project && !current?.projects.includes(target.project)) || (limit != null && body.budget !== 'units:' + limit)) {
          res.writeHead(409);
          return reply({ ...v, code: 'AssignmentRestricted', safe_message: '交办配置已更新' });
        }
      }
      const run = crypto.randomUUID();
      saved.set(body.idempotency_key,{text,value:run});
      const index=assignments.findIndex((item)=>item.session===body.session);
      if(index>=0) assignments.unshift({...assignments.splice(index,1)[0],submitted:true,run});
      runs.push({ ...v, run, session: body.session, source:'UserTurn', workspace:sessions.find((s) => s.session === body.session)?.workspace ?? workspace,
        status:'Complete', last_stream_seq:1 });
      turns.set(run, { ...v, event_id: 'event-'+run, kind: 'RunAccepted', stream_seq:1, run_id:run, ts_unix_ms:Date.now(),
        payload: { RunAccepted: { source:'UserTurn', session_ref:body.session, input_ref:body.input } } });
      answers.set(run, body.input.includes('只返回 JSON') ? JSON.stringify({ workflow:'整理候选资料 → 按主题归类 → 人工复核清单',bots:[{name:'资料编辑',duty:'逐条核对来源并整理摘要'}] }) : '本机演示已收到交办，未调用模型或工具。');
      if (!body.input.includes('只返回 JSON') && !target) {
        answers.delete(run);
        startExample(run,'**示例运行完成**，3 项检查全部通过。\n\n- 工作区创建后可以重新打开。\n- 重新进入对话时，历史消息保持原有顺序。\n\n预览使用模拟输出，没有在本机执行命令。',body.composer);
      }
      return reply(run);
    }
    if (path.endsWith('/approvals')) return reply([]);
    if (path.endsWith('/charter')) {
      if (path !== 'brain/workspaces/'+workspace+'/charter') return reply(null);
      if (req.method === 'GET') return reply(charter);
      if (req.method === 'POST' && body.record?.workspace === workspace && body.expected_version === charter.version) {
        const next = { ...body.record,version:charter.version+1 };
        next.digest = 'sha256:' + createHash('sha256').update(JSON.stringify(next)).digest('hex');
        const prepared = { charter:next, expected_version:charter.version, committed_version:next.version };
        saved.set('prepare-'+body.command, { text:JSON.stringify(prepared) });
        return reply(prepared);
      }
      if (req.method === 'PUT' && saved.get('prepare-'+body.command)?.text === JSON.stringify(body.change)) {
        if (saved.has(body.command)) return saved.get(body.command).text === text ? reply(saved.get(body.command).value) : res.writeHead(409).end();
        if (body.change.expected_version !== charter.version) return res.writeHead(409).end();
        charter = body.change.charter;
        const value = { ...v,event:'charter-'+charter.version };
        saved.set(body.command,{text,value});
        return reply(value);
      }
      return res.writeHead(409).end();
    }
    if (path === 'brain/workbench/remote-check' && req.method === 'POST') {
      if (body.run !== remoteRun || body.session !== sampleSession || body.workspace !== workspace ||
          body.lease !== lease || body.intent !== intent || !body.command || body.schema_version !== 1 ||
          Object.keys(body).length !== 7) return res.writeHead(409).end();
      if (remote.status === 'Waiting') {
        appendRemote('RunResumed', { wait_reason:'remote_outcome_verification' });
        appendRemote('ActionCompleted', { intent_id:intent, result_ref:'示例归档', remote_receipt:'demo-receipt' });
        appendRemote('VerificationFinished', { verifier_kind:'示例独立核验', outcome:'Pass' });
        appendRemote('RunComplete', {});
        remote.last_stream_seq = remoteEvents.length;
        remote.status = 'Complete';
        answers.set(remoteRun, null);
      }
      return reply({ ...v, check:body, last_stream_seq:remoteEvents.length });
    }
    if (path === 'brain/workbench/excerpt' && req.method === 'POST') {
      if (saved.has(body.command)) return saved.get(body.command).text === text ? reply(saved.get(body.command).value) : res.writeHead(409).end();
      const report = answers.get(body.run);
      const hash = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
      if (!report || hash(report) !== body.answer_digest || !body.excerpt?.trim() || !report.includes(body.excerpt)
          || Buffer.byteLength(body.excerpt)>1200 || body.workspace!==workspace ||
          !runs.some(r=>r.run===body.run && r.session===body.session && r.status==='Complete' && r.workspace===workspace)) return res.writeHead(409).end();
      const key = hash(body.command);
      const value = { ...v, status:'Confirmed', command:body.command, binding:hash(text), event:'report-excerpt:'+key+':receipt',candidate:'report-candidate:'+key };
      candidates.unshift({...candidate,run:'memory',origin_run:body.run,summary:body.excerpt, id:value.candidate, event:'report-excerpt:'+key+':candidate-2',
        at:Date.now(),state:'Candidate',evidence:[body.run],reviews:['Promote','Reject','Downgrade']});
      saved.set(body.command,{text,value});
      return reply(value);
    }
    if (path === 'brain/workbench/query') {
      const items = body.section === 'Cognition' && (!body.scope || body.scope === workspace) ? candidates : [];
      return reply({ ...v, section: body.section, digest: 'demo-' + items.map(i=>i.state).join('-'), total: items.length, items, next_offset: null, offset: 0 });
    }
    if (path === 'brain/workbench/review') {
      if (saved.has(body.command)) return saved.get(body.command).text === text ? reply(saved.get(body.command).value) : res.writeHead(409).end();
      const candidate = candidates.find(i => i.id===body.candidate && i.run===body.run);
      if (!candidate || body.expected_state !== candidate.state ||
          !candidate.reviews.includes(body.decision)) return res.writeHead(409).end();
      if (candidate.origin_run && body.decision==='Promote') {
        const value={ ...v,status:'Rejected',command:body.command,binding:'demo',event:'unverified' };
        saved.set(body.command,{text,value});
        return reply(value);
      }
      candidate.state = { Promote:'Promoted', Reject:'Rejected', Downgrade:'Downgraded', Retract:'Retracted' }[body.decision];
      candidate.reviews = candidate.state === 'Promoted' ? ['Retract','Downgrade'] : candidate.state === 'Downgraded' ? ['Promote'] : [];
      const value = { ...v, status:'Confirmed', command:body.command, binding:'demo', event:'demo-' + candidate.state };
      saved.set(body.command,{text,value});
      return reply(value);
    }
    if (path === 'brain/artifacts/query') {
      const artifacts = [...files.values()].filter(f => f.session === body.session).map(f => f.item);
      return reply({ ...v, session: body.session, artifacts, next_offset:null, digest:'demo-files', total:artifacts.length });
    }
    if (path === 'brain/artifacts/upload' && req.method === 'POST') {
      if (!sessions.some(s => s.session === body.session && !s.archived && s.workspace === body.workspace) ||
          !body.bytes_hex || body.bytes_hex.length > 8388608 || files.size >= 32) return res.writeHead(409).end();
      if (saved.has(body.command)) return saved.get(body.command).text === text ? reply(saved.get(body.command).value) : res.writeHead(409).end();
      const value = storeFile(body.session, body.file_name, body.media_type, Buffer.from(body.bytes_hex, 'hex'));
      saved.set(body.command,{text,value});
      return reply(value);
    }
    if (path.startsWith('brain/artifacts/') && req.method === 'GET') {
      const file = files.get(path.split('/')[2]);
      if (!file || file.session !== new URL(req.url,'http://127.0.0.1').searchParams.get('session')) return res.writeHead(404).end();
      res.setHeader('Content-Type','application/octet-stream');
      res.setHeader('Content-Disposition','attachment');
      return res.end(file.bytes);
    }
    if (path.startsWith('brain/runs/')) {
      const [, , run, op] = path.split('/');
      if (op==='adjust' && req.method==='POST') {
        const entry=runs.find(item=>item.run===run);
        const prior=adjustments.get(run);
        if(prior && prior.command===body.command) {
          if(prior.text!==text) return res.writeHead(409).end();
          return reply({...v,run,command:prior.command,state:prior.state});
        }
        if(!entry || body.run!==run || entry.status!=='Running' || body.session!==entry.session || !body.text?.trim()
            || body.after<1 || body.after>entry.last_stream_seq || prior?.state==='accepted') return res.writeHead(409).end();
        const command=body.command;
        adjustments.set(run,{command,text,state:'accepted'});
        const seq=++entry.last_stream_seq;
        transcripts.get(run).push({...v,run_id:run,event_id:run+'-'+seq,stream_seq:seq,ts_unix_ms:Date.now(),kind:'CommunicationEventReceived',
          payload:{CommunicationEventReceived:{carrier:'accepted',channel_adapter:'forme:turn-input',participant:command,scope:entry.session}}});
        listeners.get(run)?.forEach(update=>update());
        return reply({...v,run,command,state:'accepted'});
      }
      if (op==='control' && body?.Cancel && req.method==='POST') {
        const entry=runs.find(item=>item.run===run);
        if(entry?.status==='Running') {entry.status='Aborted';previews.delete(run);}
        return res.writeHead(204).end();
      }
      if (op === 'events') {
        const after = Number(new URL(req.url, 'http://127.0.0.1').searchParams.get('after'));
        const events = transcripts.get(run) ?? (run === sampleRun ? sample : run === remoteRun ? remoteEvents : [turns.get(run)]);
        if (req.url.endsWith('&live=1&follow=1')) return subscribe(run, events, after, res);
        const frame = req.url.includes('&live=1')?'event: forme-preview\ndata: '+JSON.stringify({...v,run,text:previews.get(run)??null})+'\n\n':'';
        return res.end(events.filter((event) => event && event.stream_seq > after).map((event) => 'data: '+JSON.stringify(event)+'\n\n').join('')+frame);
      }
      if (op === 'answer') return reply({ ...v, run, answer: answers.get(run)??null });
      if (op === 'pending') return reply({ ...v, run, approvals: [], unknown: [], delegations: [], pending: [] });
      return reply(runs.find((r) => r.run === run));
    }
    if (Object.hasOwn(api, path)) return reply(api[path]);
    res.writeHead(404).end();
  } catch { res.writeHead(400).end(); }
});
server.listen(port, '127.0.0.1', () => {
  port = server.address().port;
  console.log('http://127.0.0.1:' + port + '/');
});
