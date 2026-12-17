import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultOptions, selectModel, supportsOptions, usageOf, type ComposerModel, type ComposerOptions } from '../composer.ts';
import { parseQueue } from '../turn-input.ts';
import { ConversationCommands } from '../conversation.ts';
import { WorkbenchClient } from '../api/client.ts';
import type { BrainEvent, RunCommand } from '../types.ts';

const model:ComposerModel={schema_version:1,profile:'one',actual:'example:one',name:'Example',context_window:8000,efforts:['low','high'],fast:true,preferred:true};
const settings:ComposerOptions={...defaultOptions,model:'one',permission:'delegate',effort:'high',fast:true};
const second:ComposerModel={...model,profile:'two',efforts:[],fast:false,preferred:false};

test('model changes clear paid and unsupported features but retain review preference',()=>{
  assert.equal(supportsOptions(settings,[model]),true);
  assert.equal(supportsOptions(settings,[second]),false);
  assert.equal(supportsOptions({...settings,effort:'xhigh'},[model]),false);
  assert.equal(supportsOptions({...settings,model:null},[model]),false);
  assert.deepEqual(selectModel(settings,second),{...defaultOptions,model:'two',permission:'delegate'});
});

test('last completed model call determines the context meter and ambiguous windows stay unknown',()=>{
  const event=(n:number):BrainEvent=>({schema_version:1,event_id:'id'+n,run_id:'r',stream_seq:n,kind:'ModelCallFinished',
    payload:{ModelCallFinished:{model_profile:model.actual,usage:{input_tokens:n,output_tokens:4}}}});
  assert.deepEqual(usageOf([event(30),event(50)],[model]),{name:'Example',used:54,capacity:8000,input:50,output:4});
  assert.equal(usageOf([event(50)],[model,second])?.capacity,null);
  assert.equal(usageOf([event(-1)],[model]),null);
  assert.equal(usageOf([],[model]),null);
});

test('queued options survive a reload and malformed permissions are rejected',()=>{
  const draft={schema_version:1,key:'queued:new',session:'session',run:'r',workspace:'w',revision:12,profile:'agent',text:'hello',composer:settings};
  const reply={schema_version:1,draft,bound:false};
  assert.deepEqual(parseQueue(reply,'session').draft?.composer,settings);
  assert.throws(()=>parseQueue({...reply,draft:{...draft,composer:{...settings,permission:'other'}}},'session'));
});

test('retry cannot replace original model, reasoning, permission or priority',async()=>{
  const client = new WorkbenchClient(), actions = new ConversationCommands(), calls:RunCommand[]=[];
  client.submit=async value=>{calls.push(value);if(calls.length===1) throw Error('response lost');return 'r';};
  const opts={...settings};
  await assert.rejects(actions.submit(client,'s','hello','agent','w',undefined,undefined,undefined,opts)!);
  opts.fast=false;
  await actions.submit(client,'s','different','agent','w',undefined,undefined,undefined,defaultOptions);
  assert.deepEqual(calls[0].composer,settings);
  assert.deepEqual(calls[0],calls[1]);
});
