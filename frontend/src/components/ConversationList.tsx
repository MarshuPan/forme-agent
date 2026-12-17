import { pinnedFirst } from '../preferences.ts';
import type { PreferenceControls } from '../use-preferences.ts';
import { useEffect, useRef, useState } from 'react';
import { Pin, Star, Archive, Search, ArrowRight, X, MessagesSquare } from 'lucide-react';
import type { WorkbenchClient } from '../api/client.ts';
import { conversationList } from '../conversation-history.ts';
import { matchingSessions, searchPage, type SearchHit } from '../conversation-search.ts';
import type { RunSummary, WorkbenchSessionRecord } from '../types.ts';
import '../styles/conversation-actions.css';

type Props={preferences:PreferenceControls;api:WorkbenchClient; sessions:WorkbenchSessionRecord[]; runs:RunSummary[];
  current:string|null; locked:boolean; open:(session:string,run?:string)=>void};

export function ConversationList({preferences,api,sessions,runs,current,locked,open}:Props) {
  const [archived,showArchived]=useState(false);
  const [query,setQuery]=useState('');
  const [matches,setMatches]=useState<SearchHit[]>([]);
  const [searching,setSearching]=useState(false);
  const [failure,setFailure]=useState('');
  const [scope,setScope]=useState<RunSummary[]|null>(null);
  const [cursor,setCursor]=useState(0);
  const control=useRef<AbortController|null>(null);
  const field=useRef<HTMLInputElement>(null);
  const [starred,filterStars]=useState(false);
  const {view}=preferences;
  const listing=starred?sessions.filter(row=>view?.favorites.includes(row.session)):sessions;
  const rows=pinnedFirst(matchingSessions(listing,archived,query),view?.pinned??[]);
  const entries=archived ? rows.map(row=>({...row,activity:'已归档',turns:0})) : conversationList(rows,runs);
  const directory=new Map(listing.filter(item=>item.archived===archived).map(item=>[item.session,item]));
  useEffect(()=>()=>{
    control.current?.abort();
  },[]);
  useEffect(()=>{
    const shortcut=(event:KeyboardEvent)=>{
      if ((event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='k' && field.current?.getClientRects().length) {
        event.preventDefault();field.current.select();
      }
    };
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[]);
  function reset(value:string){
    control.current?.abort();control.current=null;
    setQuery(value);setScope(null);setMatches([]);setSearching(false);setCursor(0);setFailure('');
  }
  function choose(session:string,run?:string){
    if(locked)return;
    reset('');open(session,run);
  }
  async function search(){
    if(control.current||!query.trim()) return;
    const list=scope??runs.filter(r=>directory.has(r.session)&&r.source==='UserTurn');
    const batch=list.slice(cursor,cursor+12);
    const controller=new AbortController();
    control.current=controller;setSearching(true);setScope(list);
    try{
      const page=await searchPage(api,batch,query,controller.signal);
      if(controller.signal.aborted) return;
      setMatches(old=>[...old,...page.hits]);
      setCursor(cursor+batch.length);
      if(page.failed)setFailure('部分消息暂不可读');
    } catch {
      if(!controller.signal.aborted)setFailure('搜索中断，请稍后重试');
    } finally {
      if(control.current===controller){control.current=null;setSearching(false);}
    }
  }
  return <div className="recent-section">
    <div className="recent-heading"><span>{archived?'已归档':starred?'收藏':'对话'} · {directory.size}</span>
      <button type="button" className="tool favorite-filter" title="只看收藏" aria-label="只看收藏" aria-pressed={starred}
        onClick={()=>{reset('');showArchived(false);filterStars(!starred);}}><Star fill={starred?'currentColor':'none'}/></button>
      <button type="button" className="tool" title={archived?'返回对话':'查看归档'} aria-label={archived?'返回对话':'查看归档'}
        aria-pressed={archived} onClick={()=>{reset('');filterStars(false);showArchived(!archived);}}>{archived?<MessagesSquare/>:<Archive/>}</button></div>
    {preferences.error&&<p className="preference-error" role="status">{preferences.error}
      <button type="button" className="tool" onClick={preferences.retry}>核实</button></p>}
    <form role="search" className="conversation-search" onSubmit={e=>{e.preventDefault();void search();}}>
      <Search size={15}/><input ref={field} value={query} type="text" maxLength={120} aria-label="搜索对话" placeholder={archived?'搜索归档':'搜索对话'}
        onChange={e=>reset(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();reset('');}}}/>
      {query&&<button type="button" className="tool" title="清空搜索" aria-label="清空搜索" onClick={()=>{reset('');field.current?.focus();}}><X/></button>}
    </form>
    <div className="recent-runs" aria-label={archived?'已归档对话':'对话列表'}>
      {entries.map(item=><div className="session-row" key={item.session}>
        <button type="button" className="open-session" title={item.title} disabled={locked} aria-pressed={current===item.session}
        onClick={()=>choose(item.session)}><span>{item.title}</span><small>{item.activity??(item.turns?item.turns+' 轮对话':'尚无消息')}</small></button>
        {(['pin','favorite'] as const).map(kind=>{
          const enabled=!!(kind==='pin'?view?.pinned:view?.favorites)?.includes(item.session);
          const label=(enabled?'取消':'')+(kind==='pin'?'置顶':'收藏');
          const Icon=kind==='pin'?Pin:Star;
          return <button type="button" key={kind} className="tool mark-session" title={label} aria-label={label+' '+item.title}
            aria-pressed={enabled} disabled={preferences.locked||locked}
            onClick={()=>{reset(query);preferences.change({kind,session:item.session,enabled:!enabled});}}>
            <Icon fill={enabled?'currentColor':'none'}/></button>;
        })}
      </div>)}
      {!entries.length&&!query&&<p className="muted small">{archived?'暂无归档':starred?'暂无收藏':'从新对话开始'}</p>}
    </div>
    {query.trim()&&<div className="recent-runs search-hits" aria-label="消息搜索结果">
      {!entries.length&&!scope&&<p className="muted small">没有匹配的对话标题</p>}
      {matches.map(hit=>directory.has(hit.session)&&<button type="button" key={hit.run} disabled={locked} onClick={()=>choose(hit.session,hit.run)}>
        <small>{directory.get(hit.session)?.title} · {hit.source}</small><span>{hit.excerpt}</span></button>)}
      {failure&&<p role="alert" className="form-error">{failure}</p>}
      {searching?<button type="button" onClick={()=>reset(query)}>正在搜索 · 取消</button>:
        (!scope||cursor<scope.length)?<button type="button" className="search-next" onClick={()=>void search()}>
          <ArrowRight size={14}/>{scope?'继续查找 '+cursor+'/'+scope.length:'搜索消息正文'}</button>:
        <p role="status" className="muted small">{matches.length?matches.length+' 条匹配':'未找到匹配消息'}</p>}
    </div>}
  </div>;
}
