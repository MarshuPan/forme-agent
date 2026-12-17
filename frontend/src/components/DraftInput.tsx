import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { AtSign, Command } from 'lucide-react';
import type { WorkbenchClient } from '../api/client.ts';
import { catalogChoices, fileChoices, insertAt, shortcuts, triggerAt, workspaceChoices, type Choice } from '../composer-actions.ts';
import '../styles/draft-input.css';

type Props=ComponentProps<'textarea'>&{
  api:WorkbenchClient;session:string|null;workspace:string|null;files:File[];
  value:string;edit:(value:string)=>void;problem:(message:string)=>void;active:boolean;
  canAttach:boolean;canChoose:boolean;maxLength:number;
};

export function DraftInput({api,session,workspace,files,value,edit,problem,active,canAttach,canChoose,onKeyDown,...props}:Props){
  const field=useRef<HTMLTextAreaElement>(null);
  const [cursor,move]=useState<number|null>(null);
  const [index,select]=useState(0);
  const [source,update]=useState<{workspace:string|null;session:string|null;list:Choice[];error:boolean}|null>(null);
  const id=useId();
  const match=active&&!props.disabled&&cursor!==null?triggerAt(value,cursor,cursor):null;
  const mention=!!match?.mention;
  useEffect(()=>{
    if(!mention){update(null);return;}
    let live=true;
    const goals=workspace?api.goals().then(items=>workspaceChoices(items,workspace)):Promise.resolve([]);
    const attachments=session?api.artifacts(session).then(view=>catalogChoices(view,session)):Promise.resolve([]);
    void Promise.allSettled([goals,attachments]).then(results=>{
      if(live)update({workspace,session,list:results.flatMap(r=>r.status==='fulfilled'?r.value:[]),
        error:results.some(r=>r.status==='rejected')});
    });
    return ()=>{live=false;};
  },[api,mention,session,workspace]);
  const current=source?.session===session&&source.workspace===workspace?source:null;
  const options=mention?[...fileChoices(files.map(f=>f.name),'待发送文件'),...current?.list??[]]:
    shortcuts.filter(item=>(item.action!=='file'||canAttach)&&(item.action!=='model'||canChoose));
  const choices=match?options.filter(item=>(item.name+' '+item.detail).toLowerCase().includes(match.query)).slice(0,60):[];
  const selected=index<choices.length?index:0;
  const visible=!!match&&(mention||!!choices.length);
  useEffect(()=>{
    if(visible)document.getElementById(id+'-'+selected)?.scrollIntoView({block:'nearest'});
  },[visible,selected,id]);
  function track(node:HTMLTextAreaElement){
    move(node.selectionStart===node.selectionEnd?node.selectionStart:null);
    select(0);
  }
  function choose(item:Choice){
    const node=field.current;
    if(!match||!node)return;
    const next=insertAt(value,match,item.text,props.maxLength);
    move(null);
    if(!next){problem('内容超过本轮输入上限，请缩短后再引用。');return;}
    edit(next.draft);
    if(item.action){
      const selector={file:'input[type=file]',context:'.usage-control',model:'.model-control'}[item.action];
      node.form?.querySelector<HTMLElement>(selector)?.click();
    } else requestAnimationFrame(()=>{
      if(node.isConnected){node.focus();node.setSelectionRange(next.caret,next.caret);}
    });
  }
  return <>
    {visible&&<div className="draft-picker">
      <div className="picker-heading">{mention?'引用到草稿 · 仅插入文字':'快捷操作'}<span>↑ ↓ 选择　↵ 确认</span></div>
      <div id={id} role="listbox" aria-label={mention?'引用资料':'快捷操作'}>
        {choices.map((item,i)=><button type="button" role="option" tabIndex={-1} key={i} id={id+'-'+i}
          aria-selected={i===selected} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(item)}>
          {mention?<AtSign size={15}/>:<Command size={15}/>}<span>{item.name}</span><small>{item.detail}</small>
        </button>)}
      </div>
      {mention&&(!current||current.error||!choices.length)&&<p role="status">
        {!current?'正在读取…':current.error?'部分资料暂不可读':'没有匹配的资料'}</p>}
    </div>}
    <textarea {...props} ref={field} value={value} aria-controls={visible?id:undefined}
      aria-autocomplete="list" aria-activedescendant={choices.length?id+'-'+selected:undefined}
      onChange={e=>{edit(e.currentTarget.value);track(e.currentTarget);}}
      onClick={e=>track(e.currentTarget)} onBlur={()=>move(null)}
      onKeyUp={e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key))track(e.currentTarget);}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing||e.keyCode===229)return;
        if(visible&&!e.shiftKey) {
          if(e.key==='Escape'){e.preventDefault();e.stopPropagation();move(null);return;}
          if(choices.length&&['ArrowUp','ArrowDown'].includes(e.key)){
            e.preventDefault();select((selected+(e.key==='ArrowUp'?-1:1)+choices.length)%choices.length);return;
          }
          if(e.key==='Enter'||(e.key==='Tab'&&choices.length)){
            e.preventDefault();
            if(!e.repeat&&choices[selected])choose(choices[selected]);
            else if(!choices.length)move(null);
            return;
          }
        }
        onKeyDown?.(e);
      }}/>
  </>;
}
