import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePreferences, initialOptions, pinnedFirst } from '../preferences.ts';
import { catalogChoices, insertAt, triggerAt, workspaceChoices } from '../composer-actions.ts';
import { roughTokens, attachmentEstimate } from '../context-estimate.ts';
import { WorkbenchClient } from '../api/client.ts';
import { supportsOptions } from '../composer.ts';
import type { Goal } from '../goal-workspaces.ts';

const prefs={schema_version:1,revision:2,pinned:['c','a'],favorites:['b'],model:'abc',effort:'medium'};
test('preference parsing never restores execution permissions or fast mode',()=>{
  const view=parsePreferences({...prefs,permission:'full',fast:true});
  assert.deepEqual(initialOptions(view),{schema_version:1,model:'abc',effort:'medium',permission:'ask',fast:false});
  assert.equal(supportsOptions(initialOptions(view),[]),false);
  for(const malformed of [{revision:-1},{favorites:['']},{pinned:['a','a']},{effort:'never'},{model:null}]){
    assert.throws(()=>parsePreferences({...prefs,...malformed}));
  }
});
test('pin order preserves chronological order of unpinned rows without mutating the directory',()=>{
  const rows=['b','a','d','c'].map(session=>({session}));
  assert.deepEqual(pinnedFirst(rows,prefs.pinned).map(row=>row.session),['c','a','b','d']);
  assert.equal(rows[0].session,'b');
});
test('account preferences use the same command in the body and replay header',async()=>{
  const calls:string[]=[];
  const api=new WorkbenchClient(async (url,init)=>{
    calls.push(String(url));
    const headers=new Headers(init?.headers);
    if(init?.method==='PUT'){
      assert.equal(headers.get('Idempotency-Key'),'pref:a');
      assert.equal(JSON.parse(String(init.body)).command,'pref:a');
      assert.equal(headers.get('X-Forme-Csrf'),'proof');
    }
    return Response.json(String(url).endsWith('auth/session')?{schema_version:1,csrf:'proof'}:prefs);
  });
  await api.session();
  assert.deepEqual(await api.preferences(),prefs);
  await api.preferences({schema_version:1,revision:1,command:'pref:a',change:{kind:'pin',session:'c',enabled:true}});
  assert.ok(calls.slice(1).every(url=>url.endsWith('/workbench/preferences')));
});
test('mention and command triggers avoid email, URLs, selection and embedded paths',()=>{
  for(const text of ['x@example','https://','/src/code','a /file'])assert.equal(triggerAt(text,text.length,text.length),null);
  assert.equal(triggerAt('@a',0,2),null);
  assert.equal(triggerAt('请@编辑',4,4)?.query,'编辑');
  const match=triggerAt('看一下 @编 资料',6,6)!;
  assert.equal(match.query,'编');
  assert.deepEqual(insertAt('看一下 @编 资料',match,'@编辑',10),{draft:'看一下 @编辑 资料',caret:7});
  assert.equal(insertAt('看一下 @编 资料',match,'@编辑',9),null);
  assert.equal(triggerAt('x\n/Plan',7,7)?.query,'plan');
});
test('reference candidates never cross a workspace or attachment session',()=>{
  const goal:Goal={schema_version:1,id:'id',revision:3,workspace:'a',name:'工作室',goal:'发布文章',
    workflow:'',projects:['栏目'],bots:[{schema_version:1,name:'编辑',duty:'审阅'}]};
  const list=workspaceChoices([goal,{...goal,workspace:'b',name:'不可见'}],'a');
  assert.deepEqual(list.map(c=>c.name),['工作室','编辑','栏目']);
  assert.match(list[1].text,/审阅/);
  const view={schema_version:1 as const,session:'s',digest:'1',total:0,next_offset:null,artifacts:[]};
  assert.throws(()=>catalogChoices(view,'other'));
  assert.throws(()=>catalogChoices({...view,artifacts:[{schema_version:1,scope:'workbench-artifact:other',
    content_ref:'a',file_name:'private',media_type:null,content_digest:'',bytes:7}]},'s'));
});
test('estimate distinguishes UTF-8 text, binary data and oversized files',async()=>{
  assert.equal(roughTokens('abcd测试'),3);
  assert.equal(roughTokens(''),0);
  const stats=await attachmentEstimate([new File(['abcd测试'],'input.txt'),new File(['data'],'a.pdf'),
    new File([new Uint8Array([255])],'bad.txt'),new File(['x'.repeat(300000)],'big.txt')]);
  assert.deepEqual(stats,{tokens:3,read:1});
});
