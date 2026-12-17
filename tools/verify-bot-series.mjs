// Opt-in integration check. Only the disposable Rust fixture supplies the endpoint.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { WorkbenchClient } from '../frontend/src/api/client.ts';
import { accessRecord, botKey, readAccess } from '../frontend/src/bot-access.ts';
import { botActivity, readActivity, scopedItems } from '../frontend/src/bot-records.ts';
import { prepareExcerpt } from '../frontend/src/report-excerpt.ts';
import { assignmentViews } from '../frontend/src/assignments.ts';
import { cancelRemaining, mayCancel, readReport, rolePlans, submitPlan } from '../frontend/src/bot-plans.ts';
import { calendar, groupPlans, originalPlan } from '../frontend/src/plan-series.ts';

const root = resolve(import.meta.dirname, '..');
const v = { schema_version: 1 };

async function login(origin) {
  const cookies = new Map();
  const api = new WorkbenchClient(async (path, options = {}) => {
    const headers = new Headers(options.headers);
    headers.set('Origin', origin);
    if (cookies.size) headers.set('Cookie', [...cookies.values()].join('; '));
    const response = await fetch(origin + path, {
      ...options, headers, redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0];
      cookies.set(pair.split('=', 1)[0], pair);
    }
    return response;
  });
  await api.login('fixture', 'workbench fixture password 25');
  return api;
}

async function read(api) {
  const goals = await api.goals();
  const assignments = await api.assignments();
  assert.equal(goals.length, 1);
  assert.equal(assignments.length, 1);
  const [goal] = goals;
  const groups = groupPlans(rolePlans(await api.jobs(), goal.workspace, new Set([assignments[0].session])));
  assert.equal(groups.length, 1);
  return { goal, slots: groups[0] };
}

async function interrupt(origin) {
  const api = await login(origin);
  const { workspace } = await api.runtime();
  await api.saveGoal({ ...v, workspace, id: 'editorial', name: '专栏', goal: '核对一手来源',
    workflow: '先列证据，再复核', revision: 0, bots: [{ ...v, name: '审校', duty: '标出待核实内容',
      controls: { ...v, paused: false, action_limit: 1, deliverable: '复核清单',
        profile: { ...v, soul: '先求证', preferences: '结论在前' } } }], projects: [] }, 'goal:test');
  const [goal] = await api.goals();
  assert.equal(goal.bots[0].controls.profile.soul, '先求证');
  await checkBoundaries(api, goal);
  const at = (Math.floor(Date.now() / 60000) + 2) * 60000;
  const command = 'bot-plan:weekly-check';
  const plan = { ...v, at, command, session: '', revision: goal.revision, kind: 'Review', note: '列出一项待复核的工作。',
    series: { ...calendar(at, 'Weekly', 4), id: command } };
  let posts = 0;
  const unreliable = {
    jobs: () => api.jobs(),
    createAssignment: (...args) => api.createAssignment(...args),
    scheduleBot: async (item) => {
      await api.scheduleBot(item);
      if (++posts === 2) throw new Error('lost second reply');
    },
  };
  await assert.rejects(submitPlan(unreliable, goal, goal.bots[0], plan), /lost second reply/);
  const [assignment] = await api.assignments();
  const binding = await botKey(goal,goal.bots[0]);
  assert.ok(assignment.session.startsWith('session:bot-v1:' + binding + ':'));
  assert.equal((await read(api)).slots.length, 2);
  console.log('Lost the second reply. Two dates registered.');
}

async function checkBoundaries(api, goal) {
  const { workspace } = goal;
  const key = await botKey(goal,goal.bots[0]);
  let base = await api.charter(workspace) ?? { ...v, workspace, version:0, goals:[], constraints:['max-nodes:8','queue:2:16'],
    prohibitions:[], done_contract:null, review_cadence:null, actor:'Owner',digest:'sha256:pending' };
  for (const mode of ['local','blocked']) {
    const command = 'guard-' + mode;
    const next = accessRecord(base,key,{mode,peer:'',capabilities:'source.read'},[]);
    const prepared = await api.prepareCharter(workspace,next,base.version,command);
    await api.updateCharter(workspace,prepared,command);
    base = await api.charter(workspace);
    assert.equal(base.digest,prepared.charter.digest);
    assert.equal(readAccess(base,key).mode,mode);
    assert.equal(readAccess(base,key).capabilities,mode === 'local' ? 'source.read' : '');
    assert.deepEqual(base.constraints,next.constraints);
  }
  console.log('Role settings, scoped capability restriction and revocation read back.');
}

async function repair(origin) {
  const api = await login(origin);
  const { goal, slots } = await read(api);
  assert.equal(slots.length, 2);
  const plan = originalPlan(slots[0]);
  for (let i = 0; i < 2; i++) {
    assert.equal((await submitPlan(api, goal, goal.bots[0], plan)).registered, 4);
  }
  const { slots: repaired } = await read(api);
  assert.deepEqual(repaired.map(p => p.at), plan.series.times);
  assert.ok(repaired.every(mayCancel));
  assert.equal((await api.runs()).length, 0);
  assert.ok(Date.now() < plan.at);
  console.log('Four dates after repair and replay. Waiting offline until', new Date(plan.at).toISOString());
  return plan.at;
}

async function verify(origin, at) {
  const api = await login(origin);
  let { goal, slots } = await read(api);
  while (slots[0].status !== 'Complete' && Date.now() < at + 90000) {
    await sleep(1000);
    ({ slots } = await read(api));
  }
  const answer = await readReport(api, goal.workspace, slots[0]);
  assert.ok(answer.trim());
  const runs = await api.runs();
  const views = assignmentViews(await api.assignments(),(await api.workbenchSessions()).sessions,runs);
  const activity = botActivity(goal,goal.bots[0],views,runs,await api.jobs());
  assert.equal(activity.length,1);
  assert.equal((await readActivity(api,activity[0])).answer,answer);
  console.log('The scheduled report matches the activity stream.');
  const session = slots[0].session;
  const file = new File(['核对原始来源\n2026'], 'source.txt', {type:'text/plain'});
  const receipt = await api.uploadArtifact(session,goal.workspace,file,'report-source');
  assert.equal(receipt.bytes,file.size);
  assert.equal((await api.uploadArtifact(session,goal.workspace,file,'report-source')).content_ref,receipt.content_ref);
  const catalog = await api.artifacts(session);
  assert.equal(catalog.artifacts.filter(a=>a.content_ref===receipt.content_ref).length,1);
  assert.deepEqual(await (await api.artifact(receipt.content_ref,session)).arrayBuffer(),await file.arrayBuffer());
  console.log('Original upload replayed once and byte-verified through the file catalog.');
  const command = await prepareExcerpt(activity[0].run,answer,answer.trim().slice(0,100));
  const candidate = await api.submitExcerpt(command);
  assert.equal(await api.submitExcerpt(command),candidate);
  const rows = async section => scopedItems(await api.workbench(section,0,null,goal.workspace),activity,goal.workspace,section,0,null);
  const items = (await rows('Cognition')).filter(i=>i.id===candidate);
  assert.equal(items.length,1);
  assert.equal(items[0].origin_run,slots[0].run);
  assert.equal(items[0].summary,command.excerpt);
  assert.equal(items[0].state,'Candidate');
  assert.equal((await rows('Memory')).filter(i=>i.origin_run===slots[0].run).length,1);
  const reject = { ...v, run:items[0].run, candidate, command:'reject-excerpt', expected_state:'Candidate',decision:'Reject' };
  assert.equal((await api.reviewWorkbench(reject)).status,'Confirmed');
  assert.equal((await rows('Cognition')).find(i=>i.id===candidate).state,'Rejected');
  console.log('Report excerpt, duplicate receipt, candidate provenance, protected source and rejection verified.');
  await api.cancelJob(slots[1].id);
  assert.equal(await cancelRemaining(api, goal.workspace, slots.filter(mayCancel)), 2);
  await submitPlan(api, goal, goal.bots[0], originalPlan(slots[0]));
  const { slots: final } = await read(api);
  assert.deepEqual(final.map(p => p.state), ['Done', 'Cancelled', 'Cancelled', 'Cancelled']);
  assert.ok(final.slice(1).every(p => p.run === null));
  assert.equal(await readReport(api, goal.workspace, final[0]), answer);
  assert.equal((await api.runs()).length, 1);
  console.log('One unchanged report, three cancelled dates, one assignment.');
}

const windows = process.platform === 'win32';
execFileSync(windows ? 'py' : 'python3', [...(windows ? ['-3'] : []), 'tools/build_resources.py', 'check'],
  { cwd: root, stdio: 'inherit' });
const fixture = spawn('cargo', ['test', '-p', 'forme-gateway', '--lib', '-j', '3',
  'browser_runtime_preview_is_one_real_run_without_duplicate_model_calls', '--', '--ignored', '--nocapture'], {
  cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, FORME_BROWSER_RUNTIME_PREVIEW: '1', FORME_BROWSER_PLAN_PREVIEW: '1' },
});
const closed = once(fixture, 'close');
let origin, stopped = false, evidence = false;
for await (const line of createInterface({ input: fixture.stdout, crlfDelay: Infinity })) {
  console.log(line);
  if (line.startsWith('BROWSER_RUNTIME_URL=')) origin = line.slice('BROWSER_RUNTIME_URL='.length);
  if (line.startsWith('BOT_PLAN_EVIDENCE=')) evidence = line.endsWith('bot-plan:weekly-check-1');
  if (!line.startsWith('BROWSER_RUNTIME_STOP=')) continue;
  const stop = line.slice('BROWSER_RUNTIME_STOP='.length);
  assert.equal(basename(stop), 'stop-browser-preview');
  assert.match(basename(dirname(stop)), /^forme-core-stop-[a-f0-9]+$/);
  try {
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    await interrupt(origin);
    const at = await repair(origin);
    await sleep(Math.max(0, at + 1000 - Date.now()));
    await verify(origin, at);
  } finally {
    await writeFile(stop, '', { flag: 'wx' });
    stopped = true;
  }
}
assert.equal((await closed)[0], 0);
assert.ok(stopped && evidence, 'The expected scheduled fixture did not run.');
