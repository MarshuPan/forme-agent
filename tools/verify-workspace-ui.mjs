// Exercise the actual bundle with isolated in-memory data. No browser or user session.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const require = createRequire(resolve(process.argv[2] ?? 'target/goal-ui', 'package.json'));
const { JSDOM } = require('jsdom');
const dist = new URL('../frontend/dist/',import.meta.url);
const html = await readFile(new URL('index.html',dist),'utf8');
process.env.FORME_PREVIEW_PORT = '0';
const { server } = await import('../frontend/prototypes/goal-workbench/preview-server.mjs');
if (!server.listening) await once(server,'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const windows = [];

async function mount(wide) {
  const { window:w } = new JSDOM(html,{url:base+'/',pretendToBeVisual:true,runScripts:'outside-only'});
  windows.push(w);
  const d = w.document;
  const get = s=>d.querySelector(s);
  w.matchMedia = () => ({matches:wide,addEventListener(){},removeEventListener(){}});
  Object.defineProperty(w,'crypto',{value:globalThis.crypto});
  for (const prop of ['Request','Response','Headers','AbortController','AbortSignal','structuredClone','TextEncoder','TextDecoder']) {
    w[prop] = globalThis[prop];
  }
  w.fetch = (url,opt) => {
    const target = new URL(url,base);
    assert.equal(target.origin,base);
    return fetch(target,{...opt,redirect:'error'});
  };
  const file = get('script').getAttribute('src').slice(1);
  w.eval(await readFile(new URL(file,dist),'utf8'));
  async function until(check) {
    for(let i=0;i<200;i++) {
      if(check()) return;
      await sleep(25);
    }
    throw Error(String(check)+' '+d.body.textContent.slice(-520));
  }
  function choose(node,value) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
    node.dispatchEvent(new w.Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
  }
  async function click(node) {
    assert.ok(node && !node.disabled,'missing or disabled control');
    node.click();
    await sleep(40);
  }
  const btn = (name,parent=d) => [...parent.querySelectorAll('button')].find(x=>x.textContent.trim()===name);
  const bot = () => get('[aria-label="查看 Bot 档案 选题编辑"]');
  await until(()=>get('.directory .goal-tile')&&!get('.goal-tabs .tool').disabled);
  return {w,d,get,until,choose,click,btn,bot};
}

async function checkRole() {
  const {w,d,get,until,choose,click,btn,bot}=await mount(true);
  await click(get('.directory .goal-tile'));
  await click(bot());
  await until(()=>get('[name=soul]'));
  choose(get('[name=soul]'),'先核对原稿');
  await click(btn('保存 Bot'));
  await until(()=>bot()&&!bot().disabled&&!get('.goal-tabs .tool')?.disabled);
  await click(bot());
  await until(()=>get('[name=soul]'));
  assert.equal(get('[name=soul]').value,'先核对原稿');
  await click(btn('活动'));
  await until(()=>d.querySelectorAll('.record-entry').length===3);
  for(const record of d.querySelectorAll('.activity-row')) await click(record);
  await until(()=>d.querySelectorAll('.activity-detail .plan-answer').length===2);
  assert.match(get('.bot-records').textContent,/审批与动作匹配/);
  await until(()=>btn('核实原回执'));
  const probe = btn('核实原回执');
  const attempted = probe.closest('.record-entry');
  assert.match(attempted.textContent,/结果未知/);
  await click(probe);
  await until(()=>attempted.textContent.includes('demo-receipt'));
  assert.match(attempted.textContent,/示例独立核验 · Pass/);
  assert.match(attempted.textContent,/曾等待回执/);
  assert.doesNotMatch(attempted.textContent,/核实原回执/);
  const record = get('.record-entry');
  const quote = record.querySelector('.plan-answer').textContent.slice(0,10);
  await click(btn('摘录为候选',record));
  choose(get('.excerpt-editor textarea'),'不在报告中的文字');
  assert.ok(btn('提交候选').disabled);
  choose(get('.excerpt-editor textarea'),quote);
  await click(btn('提交候选'));
  await until(()=>record.textContent.includes('已提交'));
  await click(btn('资料与记忆'));
  await until(()=>get('.attachment-list'));
  const input=get('input[aria-label="添加文件"]');
  const source = new File(['原始内容\n测试'], 'readback.txt',{type:'text/plain'});
  Object.defineProperty(input,'files',{value:[source]});
  input.dispatchEvent(new w.Event('change',{bubbles:true}));
  const uploaded = ()=>[...d.querySelectorAll('.attachment-list li')].find(x=>x.textContent.includes(source.name));
  await until(uploaded);
  let downloaded;
  w.URL.createObjectURL=blob=>{downloaded=blob;return 'blob:local';};
  w.URL.revokeObjectURL=()=>{};
  w.HTMLAnchorElement.prototype.click=function(){assert.equal(this.download,source.name);};
  await click(btn('下载',uploaded()));
  await until(()=>downloaded);
  assert.deepEqual(await downloaded.arrayBuffer(),await source.arrayBuffer());
  await click(btn('记忆候选'));
  await until(()=>d.querySelectorAll('.memory-entry').length===2);
  assert.ok(get('.memory-entry').textContent.includes(quote));
  await click(btn('提交处置'));
  await until(()=>get('.memory-entry [role=status]')?.textContent.includes('拒绝'));
  assert.ok(get('.memory-entry').textContent.includes('仍为候选'));
  choose(get('.memory-entry select'),'Reject');
  await click(btn('提交处置'));
  await until(()=>get('.memory-entry')?.textContent.includes('已拒绝'));
  await click(btn('提交处置'));
  await until(()=>get('.bot-records').textContent.includes('已提升'));
  await click(btn('提交处置'));
  await until(()=>get('.bot-records').textContent.includes('已撤回'));
  await click(get('[aria-label=返回团队]'));
  await click(get('[aria-label="查看 Bot 档案 审校"]'));
  await click(btn('资料与记忆'));
  await until(()=>get('.bot-records')?.textContent.includes('暂无交办'));
  assert.ok(!get('.memory-entry'));
  console.log('PASS profile, two reports, approval, remote receipt check, file bytes, excerpt rejection, sample review/retraction, isolation');
}

async function checkControls() {
  const {get,until,choose,click,btn,bot}=await mount(false);
  await click(btn('排队'));
  await until(()=>get('.queue-line'));
  assert.match(get('.queue-line').textContent,/独立开发者访谈/);
  choose(get('[aria-label="小游戏产研整体优先级"]'),'4');
  await until(()=>get('[aria-label="益智小游戏优先级"]').value==='4');
  assert.equal(get('[aria-label="双人棋盘优先级"]').value,'4');
  choose(get('[aria-label="双人棋盘优先级"]'),'5');
  await until(()=>get('.queue-line').textContent.includes('双人棋盘'));
  await click(btn('保存排队规则'));
  await until(()=>get('.project-queue [role=status]')?.textContent.includes('已保存'));
  await click(btn('目标工作区'));
  await click(btn('排队'));
  await until(()=>get('.queue-line'));
  assert.match(get('.queue-line').textContent,/双人棋盘/);
  await click(btn('目标工作区'));
  await click(get('.directory .goal-tile'));
  await click(bot());
  await until(()=>get('[name=soul]'));
  assert.equal(get('[name=soul]').value,'先核对原稿');
  await click(btn('运行环境'));
  await until(()=>get('select[name=location]'));
  choose(get('select[name=location]'),'peer');
  await until(()=>get('input[name=peer]'));
  choose(get('input[name=peer]'),'office-01');
  choose(get('textarea[name=capabilities]'),'source.read');
  await click(btn('保存执行限制'));
  await until(()=>get('.bot-access')?.textContent.includes('已核对最新限制'));
  await click(btn('档案'));
  await click(btn('运行环境'));
  await until(()=>get('input[name=peer]'));
  assert.equal(get('input[name=peer]').value,'office-01');
  choose(get('select[name=location]'),'blocked');
  await click(btn('保存执行限制'));
  await until(()=>get('.bot-access')?.textContent.includes('已核对最新限制'));
  assert.equal(get('select[name=location]').value,'blocked');
  const c=await (await fetch(base+'/api/v1/brain/workspaces/studio/charter')).json();
  assert.ok(c.constraints.includes('queue:2:32') && c.constraints.includes('priority:5:project:board'));
  assert.ok(c.constraints.includes('priority:4:project:puzzle'));
  assert.ok(!c.constraints.some(x=>x.startsWith('bot-allow:')));
  assert.ok(c.constraints.some(x=>x.startsWith('bot-map:')));
  assert.equal(c.version,4);
  console.log('PASS narrow mode, project ordering, peer restriction and revocation with queue intact');
}
try {
  await checkRole();
  await checkControls();
} finally {
  for (const win of windows) win.close();
  server.closeAllConnections();
  server.close();
}
