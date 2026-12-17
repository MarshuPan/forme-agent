import { useEffect, useMemo, useState } from 'react';
import { roughTokens, attachmentEstimate } from '../context-estimate.ts';
import type { ConversationTurn } from '../conversation-history.ts';

export type DraftContext={text:string;files:File[];turns:ConversationTurn[]};
const format=(value:number)=>value.toLocaleString('en-US');

export function ContextEstimate({draft,capacity,model}:{draft:DraftContext;capacity?:number;model:string}){
  const {text,files,turns}=draft;
  const [estimate,save]=useState<{files:File[];tokens:number;read:number}|null>(null);
  useEffect(()=>{
    if(!files.length)return;
    let live=true;
    void attachmentEstimate(files).then(result=>{if(live)save({...result,files});});
    return ()=>{live=false;};
  },[files]);
  const history=useMemo(()=>turns.reduce((n,t)=>n+roughTokens(t.input??'')+roughTokens(t.answer??''),0),[turns]);
  const prompt=roughTokens(text);
  const attachments=!files.length?{tokens:0,read:0}:estimate?.files===files?estimate:null;
  const total=prompt+(attachments?.tokens??0);
  return <div className="usage-estimate">
    <p><b>{attachments?'本轮新增约 '+format(total)+' tokens':'正在估算附件…'}</b></p>
    <p>草稿 {format(prompt)} · 文本附件 {attachments?format(attachments.tokens):'…'}</p>
    {files.length>0&&<p>{files.length} 个附件 · {format(Math.ceil(files.reduce((n,f)=>n+f.size,0)/1024))} KB
      {attachments&&attachments.read<files.length?' · '+(files.length-attachments.read)+' 个未计入':''}</p>}
    <p>已载入历史约 {format(history)} tokens</p>
    <p>{model} · 窗口 {capacity?format(capacity):'未知'}</p>
    {capacity&&total>=capacity&&<p role="status">本轮估算已达窗口上限，建议精简。</p>}
    <small>按约 1 个汉字或 4 个英文字符折算，仅估算 256 KB 以内的常见文本附件。历史按问答单列，实际裁剪、工具和系统内容由运行时决定。</small>
  </div>;
}
