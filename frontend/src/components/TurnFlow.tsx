import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, ChevronRight, Copy, LoaderCircle, SquareTerminal, Wrench, CircleAlert } from 'lucide-react';
import { TerminalOutput } from './TerminalOutput.tsx';
import Markdown from 'markdown-to-jsx';
import { phaseText, turnSteps, type Step } from '../turn-activity.ts';
import { isFinished } from '../types.ts';
import type { ConversationTurn } from '../conversation-history.ts';
import { runStatusMessage } from '../run-status.ts';

export function CopyText({value,label}:{value:string;label:string}) {
  const [state,show] = useState('');
  useEffect(()=>{ if(state){const timer=setTimeout(()=>show(''),1800);return ()=>clearTimeout(timer);} },[state]);
  return <button type="button" className="tool" title={state||label} aria-label={state||label} onClick={async()=>{
    try {await navigator.clipboard.writeText(value);show('已复制');}
    catch {show('无法复制');}
  }}>{state==='已复制'?<Check/>:state?<CircleAlert/>:<Copy/>}</button>;
}

function CodeBlock({children}:{children?:ReactNode}) {
  const block=useRef<HTMLPreElement>(null);
  const [text,setText]=useState('');
  useEffect(()=>setText(block.current?.textContent??''),[children]);
  return <div className="chat-code"><CopyText value={text} label="复制代码"/><pre ref={block}>{children}</pre></div>;
}
function Link({children,href}:{children:ReactNode;href?:string}) {
  return href && /^https?:\/\//i.test(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
}
const options={disableParsingRawHTML:true,forceBlock:true,overrides:{
  pre:CodeBlock, a:Link, img:({alt}:{alt?:string})=><span>{alt}</span>,
  table:({children}:{children:ReactNode})=><div className="table-scroll"><table>{children}</table></div>
}};

function ActivityRow({step}:{step:Step}) {
  const [expanded,setExpanded]=useState<boolean|null>(null);
  const out=useRef<HTMLPreElement>(null);
  const follow=useRef(true);
  const running=step.phase==='running', problem=['failed','unknown','denied'].includes(step.phase);
  const open=expanded??(problem||running&&step.terminal);
  const Icon=step.terminal?SquareTerminal:problem?CircleAlert:Wrench;
  useEffect(()=>{if(open && follow.current && out.current)out.current.scrollTop=out.current.scrollHeight;},[step.output,open]);
  const elapsed=step.started!=null && step.ended!=null && step.ended>=step.started ? step.ended-step.started:null;
  return <div className="operation" data-state={step.phase}>
    <button className="operation-line" aria-expanded={open} onClick={()=>setExpanded(!open)}>
      <Icon size={16}/><span>{step.terminal?(step.command||'终端'):step.title}</span>
      <small>{running&&<LoaderCircle className="flow-spin" size={13}/>}{phaseText[step.phase]}
        {elapsed!==null && elapsed>=1000?' · '+Math.round(elapsed/1000)+' 秒':''}</small><ChevronRight size={14}/>
    </button>
    {open && <div className={step.terminal?'operation-console':'operation-info'}>
      <div><span>{step.terminal?'终端':step.title}{step.backend?' · '+step.backend:''}</span>
        {(step.command||step.output)&&<CopyText value={[step.command,step.output].filter(Boolean).join('\n')} label="复制输出"/>}</div>
      {step.terminal ? <TerminalOutput
        value={(step.command ? '$ ' + step.command + '\n' : '') + (step.styled ?? step.output)}
        plain={[step.command, step.output].filter(Boolean).join('\n')}/>
        : (step.command||step.output)&&<pre ref={out} onScroll={e=>{const node=e.currentTarget;follow.current=node.scrollHeight-node.scrollTop-node.clientHeight<25;}}>
        {step.command&&<strong>{'$ '+step.command+'\n'}</strong>}{step.output}</pre>}
      {step.clipped&&<small>仅显示部分输出</small>}
      {step.detail&&<small>{step.detail}</small>}
    </div>}
  </div>;
}

export function TurnFlow({turn,plan}:{turn:ConversationTurn;plan?:ReactNode}) {
  const steps=useMemo(()=>turnSteps(turn.events.events),[turn.events.events]);
  const text=turn.answer??turn.preview;
  const active=!isFinished(turn.summary.status)&&turn.summary.status!=='Waiting';
  return <>
    {steps.length>0&&<div className="operation-list">{steps.map(step=><ActivityRow key={step.id} step={step}/>)}</div>}
    {plan??(text!=null?<div className="reply-body" data-live={active}>
      <Markdown options={options}>{text}</Markdown>{active&&<span className="writing-mark"/>}
    </div>:active && steps.some(s=>s.phase==='running')?null:<div className="reply-state">{active&&<LoaderCircle size={15} className="flow-spin"/>}
      {active?'正在处理':turn.summary.status==='Aborted'?'已停止':runStatusMessage(turn.summary)}</div>)}
  </>;
}
