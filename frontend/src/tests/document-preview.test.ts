import { test } from 'node:test';
import assert from 'node:assert/strict';
import { docx, xlsx, pdf, archive } from './preview-samples.ts';
import { officeText } from '../office-text.ts';
import { pdfText } from '../pdf-text.ts';
import { excerpt, previewType, companionFile, textLimit } from '../document-text.ts';
import { addDraftFiles } from '../draft-files.ts';

test('Word extracts visible runs and paragraphs only',()=>{
  assert.equal(officeText(docx(),'docx').text,'访谈笔记\n确认数据来源与授权范围。');
});
test('Excel retains cell addresses, shared and inline strings, cached results only',()=>{
  const text=officeText(xlsx(),'xlsx').text;
  assert.match(text,/sheet1/);
  assert.match(text,/A1 读者访谈\tB1 5\tC1 已确认/);
  assert.doesNotMatch(text,/2\+3/);
});
test('Office rejects malformed parts, entity declarations, unsafe paths and inflated XML',()=>{
  for(const xml of ['<x>', '<!DOCTYPE d><t>x</t>', '<t>'.repeat(100)+'x'+'</t>'.repeat(100),
    '<t>'+'x'.repeat(8*1024*1024)+'</t>']){
    assert.throws(()=>officeText(archive({'word/document.xml':xml}),'docx'));
  }
  assert.throws(()=>officeText(archive({'../word/document.xml':'<t>x</t>'}),'docx'));
  assert.throws(()=>officeText(new Uint8Array(100),'docx'));
});
test('PDF text layer is extracted while blank and damaged files surface an explicit error',async()=>{
  assert.equal((await pdfText(pdf())).text,'forme project brief');
  await assert.rejects(pdfText(pdf(true)),/文字识别/);
  await assert.rejects(pdfText(new Uint8Array([0,1])),/无法读取/);
});
test('only allowed raster types are images and visible excerpts obey file count and duplicate limits',async()=>{
  assert.equal(previewType(new File(['test'],'image.svg',{type:'image/svg+xml'})),null);
  assert.equal(previewType(new File(['test'],'image.jpg',{type:'image/jpeg'})),'image');
  const file=new File(['test'],'input.docx');
  const result=excerpt('x'.repeat(textLimit-1)+'🌟abc');
  assert.equal(result.truncated,true);
  assert.equal(result.text.length,textLimit-1);
  const draft=companionFile(file,result);
  assert.match(await draft.text(),/^节选 · input.docx/);
  assert.equal(addDraftFiles([file,draft],[companionFile(file,result)]).files.length,2);
  assert.equal(addDraftFiles(Array(8).fill(file),[draft]).files.length,8);
});
