import { ContextEstimate, type DraftContext } from './ContextEstimate.tsx';
import type { PreferenceControls } from '../use-preferences.ts';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronsUpDown, Gauge, LogOut, Settings, ShieldCheck, ShieldQuestion, ShieldAlert, Zap } from 'lucide-react';
import { effortLabels, permissionLabels, selectModel, usageOf, type ComposerModel, type ComposerOptions, type Permission } from '../composer.ts';
import type { BrainEvent } from '../types.ts';
import '../styles/composer.css';

type PopupProps = {
  label:string; name:string; trigger:ReactNode; disabled?:boolean; title?:string;
  children:(close:()=>void)=>ReactNode;
};
function Popup({label,name,trigger,disabled,title,children}:PopupProps) {
  const id=useId();
  const anchor=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLDivElement>(null);
  const [open,show]=useState(false);
  function close(){ show(false);anchor.current?.focus({preventScroll:true}); }
  useLayoutEffect(()=>{
    if (!open) return;
    const button=anchor.current!, box=panel.current!;
    function place(){
      const rect=button.getBoundingClientRect();
      if (!rect.width || button.disabled) {show(false);return;}
      const above=rect.top>innerHeight-rect.bottom;
      box.style.maxHeight=Math.max(0,(above?rect.top:innerHeight-rect.bottom)-16)+'px';
      box.style.left=Math.max(8,Math.min(innerWidth-box.offsetWidth-8,rect.left+(rect.width-box.offsetWidth)/2))+'px';
      box.style.top=(above?rect.top-8-box.offsetHeight:rect.bottom+8)+'px';
    }
    const outside=(e:Event)=>{if (!box.contains(e.target as Node) && !button.contains(e.target as Node)) show(false);};
    const keys=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}
      if(['ArrowUp','ArrowDown'].includes(e.key)){
        const items=Array.from(box.querySelectorAll<HTMLButtonElement>('button:enabled'));
        if (!items.length) return;
        e.preventDefault();
        const next=items.indexOf(document.activeElement as HTMLButtonElement)+(e.key==='ArrowUp'?-1:1);
        items[(next+items.length)%items.length].focus();
      }
    };
    place();
    const observer=new ResizeObserver(place);
    observer.observe(box); observer.observe(button);
    window.addEventListener('resize',place);
    document.addEventListener('scroll',place,true);
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside);
    document.addEventListener('keydown',keys,true);
    (box.querySelector<HTMLElement>('button[aria-pressed=true],button:enabled')??box).focus({preventScroll:true});
    return ()=>{
      observer.disconnect();
      window.removeEventListener('resize',place);
      document.removeEventListener('scroll',place,true);
      document.removeEventListener('pointerdown',outside,true);
      document.removeEventListener('focusin',outside);
      document.removeEventListener('keydown',keys,true);
    };
  },[open]);
  return <>
    <button type="button" className={'compose-control '+name} ref={anchor} aria-label={label} title={title??label} disabled={disabled}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open?id:undefined} onClick={()=>show(!open)}>{trigger}</button>
    {open && createPortal(<div className="compose-popover" tabIndex={-1} ref={panel} role="dialog" id={id}
      aria-label={label}>{children(close)}</div>,document.body)}
  </>;
}

export function AccountFooter({name,settings,logout,busy,active}:{
  name:string; settings:()=>void; logout:()=>void; busy:boolean; active:boolean;
}) {
  return <footer className="sidebar-footer owner-footer">
    <Popup label={'账号 · '+name} name="owner-menu" disabled={busy} trigger={<>
      <span className="owner-avatar">{[...name.trim()][0]?.toUpperCase()??'F'}</span>
      <strong>{name}</strong><ChevronsUpDown size={14}/></>}>
      {close=><><div className="compose-heading">{name}</div>
        <button type="button" onClick={()=>{close();settings();}}><Settings/>设置</button>
        <button type="button" disabled={busy} onClick={()=>{close();logout();}}><LogOut/>退出登录</button></>}
    </Popup>
    <button type="button" className="compose-control owner-settings" aria-label="设置" title="设置" aria-current={active?'page':undefined}
      onClick={settings}><Settings size={17}/></button>
  </footer>;
}

const permissions = {
  ask:[ShieldQuestion,'每次执行工具前都向你确认'],
  delegate:[ShieldCheck,'自动处理已授权的低风险文件读取'],
  full:[ShieldAlert,'使用工作区已授权的全部能力，仍需遵守强制审批'],
} as const;
function PermissionMenu({value,choose}:{value:Permission; choose:(value:Permission)=>void}) {
  const [confirm,setConfirm]=useState(false);
  if (confirm) return <><div className="compose-heading">开启完全访问？</div>
    <p>当前对话可直接使用工作区已放行的工具，包括修改文件。系统禁止项和强制审批始终有效。</p>
    <div className="access-confirm"><button type="button" onClick={()=>setConfirm(false)}>返回</button>
      <button type="button" className="confirm-access" onClick={()=>choose('full')}>确认开启</button></div></>;
  return <><div className="compose-heading">权限</div>{(Object.keys(permissions) as Permission[]).map(key=>{
    const [Icon,hint]=permissions[key];
    return <button type="button" key={key} aria-pressed={value===key}
      onClick={()=>key==='full'&&key!==value?setConfirm(true):choose(key)}>
      <Icon/><span>{permissionLabels[key]}<small>{hint}</small></span>{value===key&&<Check/>}</button>;
  })}</>;
}

export function ComposerBar({draft,preferences,options,models,change,disabled,events,empty,available}:{
  draft:DraftContext; preferences:PreferenceControls; options:ComposerOptions; models:ComposerModel[]; change:(value:ComposerOptions)=>void; disabled:boolean;
  events:BrainEvent[]; empty:boolean; available:boolean;
}) {
  const saved=preferences.view;
  const isDefault=!!saved && saved.model===options.model && saved.effort===options.effort;
  const selected=models.find(m=>m.profile===options.model);
  const model=options.model ? selected : models.find(m=>m.preferred);
  const modelLabel=options.model && !selected?'模型不可用':model?.name??'自动选择';
  const permission=available?permissionLabels[options.permission]:'系统权限';
  const [Shield]=permissions[options.permission];
  const effort=options.effort?effortLabels[options.effort]:'默认';
  const usage=usageOf(events,models);
  const capacity=usage ? usage.capacity : empty?model?.context_window:null;
  const used=usage?.used??(empty?0:null);
  const pct=capacity&&used!==null?Math.min(100,used*100/capacity):null;
  const percent=pct===null?'—':pct>0&&pct<1?'<1%':Math.round(pct)+'%';
  const format=(value:number)=>value.toLocaleString('en-US');
  const details=used===null?'暂未返回用量':!usage&&empty?'尚未调用模型':format(used)+(capacity?' / '+format(capacity):'')+' tokens';
  const fastHint=model?.fast?'Fast 模式 · 请求优先处理，可能增加费用':'当前模型不支持 Fast 模式';
  return <>
    <Popup name={'permission-control '+options.permission} label={'权限 · '+permission} disabled={disabled||!available}
      trigger={<><Shield size={16}/><span>{permission}</span><ChevronDown size={13}/></>}>
      {close=><PermissionMenu value={options.permission} choose={permission=>{change({...options,permission});close();}}/>}
    </Popup>
    <Popup name="model-control" label={'选择模型 · '+modelLabel} disabled={disabled||!available||!models.length}
      trigger={<><span>{modelLabel}</span><ChevronDown size={13}/></>}>
      {close=><><div className="compose-heading">选择模型</div>
        <button type="button" aria-pressed={!options.model} onClick={()=>{change(selectModel(options,null));close();}}>
          <span>自动选择<small>跟随主脑路由</small></span>{!options.model&&<Check/>}</button>
        {models.map(m=><button type="button" key={m.profile} aria-pressed={m===selected}
          onClick={()=>{if (m!==selected) change(selectModel(options,m));close();}}>
          <span>{m.name}<small>{m.profile} · {format(m.context_window)} tokens{m.vision_binding?' · 支持看图':''}</small></span>{m===selected&&<Check/>}
        </button>)}
        <button type="button" className="save-default" disabled={preferences.locked||isDefault||!!options.model&&!selected}
          onClick={()=>preferences.change({kind:'model',model:options.model,effort:options.effort})}>
          <span>{preferences.busy?'正在同步…':isDefault?'已是默认设置':options.model?'设为默认模型与强度':'恢复自动选择'}
            <small>{options.model?modelLabel+' · '+effort:'自动选择'} · 权限与 Fast 不保留</small></span>{isDefault&&<Check/>}
        </button>
        {preferences.error&&<button type="button" onClick={preferences.retry}>{preferences.error} 核实</button>}</>}
    </Popup>
    <Popup name="effort-control" label={'思考强度 · '+effort} disabled={disabled||!model?.efforts.length}
      title={model?.efforts.length?'思考强度 · '+effort:'当前模型不支持调整思考强度'}
      trigger={<><Gauge size={15}/><span>{effort}</span><ChevronDown size={13}/></>}>
      {close=><><div className="compose-heading">思考强度</div>
        {[null,...model?.efforts??[]].map(v=><button type="button" key={v??'default'} aria-pressed={options.effort===v}
          onClick={()=>{change({...options,model:model!.profile,effort:v});close();}}>
          <span>{v?effortLabels[v]:'模型默认'}</span>{options.effort===v&&<Check/>}</button>)}</>}
    </Popup>
    <button className="compose-control fast-control" type="button" disabled={disabled||!model?.fast} title={fastHint}
      aria-label="Fast 模式" aria-pressed={options.fast} onClick={()=>change({...options,model:model!.profile,fast:!options.fast})}>
      <Zap size={15} fill={options.fast?'currentColor':'none'}/><span>Fast</span></button>
    <Popup name="usage-control" label={'上下文用量 · '+percent} title={'上下文用量 · '+details} trigger={<>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="7.5" stroke="#dadbdb" strokeWidth="2.8"/>
        {pct!==null&&<circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="2.8" pathLength="100"
          strokeDasharray={pct+' 100'} transform="rotate(-90 10 10)"/>}</svg><span>{percent}</span></>}>
      {()=> <><div className="compose-heading">上下文用量</div>
        {usage&&<p>{usage.name}</p>}<p><b>{details}</b></p>
        {usage&&<p>最近一次调用 · 输入 {format(usage.input)} · 输出 {format(usage.output)}</p>}
        {pct!==null&&<progress max={100} value={pct} aria-label="上下文占用"/>}
        <ContextEstimate draft={draft} capacity={model?.context_window} model={modelLabel}/></>}
    </Popup>
  </>;
}
