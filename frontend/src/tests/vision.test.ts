import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultOptions, type ComposerModel } from '../composer.ts';
import { ConversationCommands } from '../conversation.ts';
import { WorkbenchClient } from '../api/client.ts';
import type { RunCommand } from '../types.ts';
import { imageIssue,imageReference } from '../vision.ts';
import { fit } from '../scan-pages.ts';

const model:ComposerModel={schema_version:1,profile:'primary',name:'fixture',context_window:32000,actual:'provider:fixture',
  efforts:[],preferred:true,fast:false,vision_binding:'sha256:'+'b'.repeat(64)};
const file=new File(['image'],'first.png',{type:'image/png'});
const other=new File(['image'],'second.png',{type:'image/png'});
const options={...defaultOptions,model:model.profile};
const consent={binding:model.vision_binding!,profile:model.profile,files:[file]};
const digest=Buffer.from(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())).toString('hex');
const receipt={schema_version:1 as const,bytes:file.size,scope:'workbench-artifact:s',
  content_ref:'content:sha256:'+'a'.repeat(64),content_digest:'sha256:'+digest,file_name:file.name,media_type:file.type};

test('image consent is bounded by model, file count, bytes and type',()=>{
  assert.ok(imageIssue([file]));
  assert.ok(imageIssue([file,other,file],model));
  assert.ok(imageIssue([file,new File([new Uint8Array(4194304)],'a.png',{type:file.type})],model));
  assert.ok(imageIssue([new File(['x'],'fake.svg',{type:'image/svg+xml'})],model));
  assert.equal(imageIssue([file,other],model),'');
});
test('OCR raster bounds apply to oversized pages and reject invalid dimensions',()=>{
  for(const [width,height] of [[6000,9000],[1800,100],[100,7500],[360,300]]){
    const scale=fit(width,height);
    assert.ok(width*height*scale*scale<=4000001);
    assert.ok(Math.max(width,height)*scale<=3200);
  }
  assert.throws(()=>fit(0,6));
  assert.throws(()=>fit(NaN,100));
});
test('image reference requires the same session, name, digest and upload identity',async()=>{
  assert.equal(await imageReference(file,receipt,'s'),receipt.content_ref);
  await assert.rejects(imageReference(file,receipt,'other'));
  for(const change of [{file_name:'x'},{bytes:33},{media_type:'image/jpeg'},{content_digest:'altered'},{content_ref:'file:legacy'}]){
    await assert.rejects(imageReference(file,{...receipt,...change},'s'));
  }
});
test('only selected image receipts reach v2 and retry reuses the original authorization',async()=>{
  const api=new WorkbenchClient(),commands=new ConversationCommands(),calls:RunCommand[]=[];
  let uploads=0;
  api.uploadArtifact=async(_s,_w,value)=>{uploads++;return {...receipt,file_name:value.name};};
  api.submit=async value=>{calls.push(value);if(calls.length===1)throw Error('reply lost');return 'run';};
  await assert.rejects(commands.submit(api,'s','look','agent',null,undefined,undefined,undefined,options,[file,other],undefined,consent)!);
  await commands.submit(api,'s','replace','agent');
  assert.equal(uploads,2);
  assert.deepEqual(calls[0],calls[1]);
  assert.deepEqual(calls[0].composer,{...options,schema_version:2,images:[receipt.content_ref],vision_binding:consent.binding});
  await commands.submit(api,'s','text','agent',null,undefined,undefined,undefined,options,[file]);
  assert.deepEqual(calls[2].composer,options);
  assert.equal(commands.submit(api,'s','queued','agent',null,undefined,undefined,'queued:one',options,[file],undefined,consent),null);
});
