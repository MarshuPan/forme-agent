import { imageIssue } from '../vision.ts';
import type { ComposerModel } from '../composer.ts';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Paperclip, X } from 'lucide-react';
import { companionFile, previewType, type Excerpt, type PreviewType } from '../document-text.ts';
import '../styles/draft-attachments.css';

function Picture({file}:{file:File}){
  const [src,setSrc]=useState('');
  const [failed,fail]=useState(false);
  useEffect(()=>{
    const url=URL.createObjectURL(file);
    setSrc(url);fail(false);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  if(failed)return <span>图片无法显示</span>;
  return src?<img src={src} alt={file.name} onError={()=>fail(true)}/>:null;
}

type ImageControls={model?:ComposerModel;selected:File[];select:(files:File[])=>void};
function Preview({file,kind,close,add,full,model,selected,select}:ImageControls&{file:File;kind:PreviewType;close:()=>void;add:(value:File)=>void;full:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [content,setContent]=useState<Excerpt|null>(null);
  const [error,setError]=useState('');
  const [scan,recognize]=useState(false);
  const [progress,status]=useState('');
  const included=selected.includes(file);
  const issue=imageIssue([...selected,file],model);
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  useEffect(()=>{
    if(kind==='image'&&!scan)return;
    setError('');setContent(null);status(scan?'准备识别…':'正在本地提取文字…');
    let worker:Worker|undefined;
    let timer:number|undefined;
    const stop=()=>{worker?.terminate();window.clearTimeout(timer);};
    try{
      worker=scan?new Worker(new URL('../ocr-worker.ts',import.meta.url),{type:'module'}):new Worker(new URL('../document-worker.ts',import.meta.url),{type:'module'});
      timer=window.setTimeout(()=>{stop();setError('提取超时，请拆分文档后重试。');},scan?60000:12000);
      worker.onmessage=({data})=>{
        // PDF.js may announce its own worker readiness before text is available.
        if(data?.kind==='progress'){status(data.value);return;}
        if(data?.kind!=='preview')return;
        stop();
        if(data.result)setContent(data.result);
        else setError(data.error);
      };
      worker.onerror=()=>{stop();setError('无法启动本地预览，请重新加载工作台。');};
      worker.postMessage({file,kind:scan?'ocr':kind});
    }catch{stop();setError('浏览器无法启动本地预览。');}
    return stop;
  },[file,kind,scan]);
  const extract=kind!=='text';
  return createPortal(<dialog className="attachment-dialog" ref={dialog} aria-label="本地预览"
    onCancel={e=>{e.preventDefault();close();}}>
    <header><strong>{file.name}</strong>
      <button type="button" className="tool" onClick={close} aria-label="关闭预览"><X size={17}/></button>
    </header>
    {kind==='image'&&!scan&&<Picture file={file}/>}
    {error?<p role="alert">{error}</p>:content?extract?
      <textarea aria-label="校对文字摘录" value={content.text} maxLength={32000}
        onChange={e=>setContent({...content,text:e.target.value})}/>:<pre>{content.text}</pre>:
      (scan||kind!=='image')&&<p role="status">{progress}</p>}
    {content?.truncated&&<p role="status">仅展示节选，最多 32,000 个字符{kind==='pdf'?'或前 '+(scan?5:32)+' 页':''}。</p>}
    {kind==='image'&&!scan&&<p>{included?'本轮已选中这张原图。':issue||'选择看图后，本轮会将原图发送给 '+model?.name+'，可能产生额外费用。'}</p>}
    {scan&&content&&<p>请核对识别结果，尤其是数字和专有名词。</p>}
    {(kind==='image'||kind==='pdf')&&<div className="image-actions">
      <button type="button" className="secondary-button" onClick={()=>{setContent(null);setError('');recognize(!scan);}}>
        {scan?'返回预览':kind==='pdf'?'识别扫描页 · 前 5 页':'本地识别文字'}</button>
      {kind==='image'&&!scan&&(included||!issue)&&<button type="button" className="primary-button"
        onClick={()=>{select(included?selected.filter(f=>f!==file):[...selected,file]);close();}}>
        {included?'取消这张图':'让 '+model?.name+' 看图'}</button>}
    </div>}
    <footer><span>{extract&&content?'原件仍在草稿中。仅发送文字时，请加入摘录后移除原件。':kind==='image'?'本地预览 · 选择看图后，发送消息时才会传给模型。':'本地文本预览'}</span>
      {extract&&content&&<button type="button" className="primary-button" disabled={full||!content.text.trim()}
        onClick={()=>{add(companionFile(file,content));close();}}>{full?'附件已满':'加入文字摘录'}</button>}
    </footer>
  </dialog>,document.body);
}
type Props=ImageControls&{files:File[];locked:boolean;remove:(value:File)=>void;add:(file:File)=>void};
export function DraftAttachments({files,locked,remove,add,...images}:Props){
  const [open,show]=useState<File|null>(null);
  const kind=open&&previewType(open);
  return <>
    <ul className="draft-files" aria-label="待发送附件">{files.map((file,index)=>{
      const type=previewType(file);
      return <li key={index}>
        <button type="button" className="file-preview" disabled={locked||!type}
          title={type?'本地预览 · '+file.name:file.name} aria-label={(type?'预览 ':'附件 ')+file.name}
          onClick={()=>show(file)}>
          {type==='image'?<Picture file={file}/>:type?<FileText size={15}/>:<Paperclip size={14}/>}
          <span>{file.name}</span>{images.selected.includes(file)&&<b>看图</b>}<small>{Math.ceil(file.size/1024)} KB</small>
        </button>
        <button type="button" className="tool" title="移除附件" aria-label={'移除 '+file.name}
          disabled={locked} onClick={()=>remove(file)}><X/></button>
      </li>;
    })}</ul>
    {open&&kind&&files.includes(open)&&!locked&&<Preview {...images} file={open} kind={kind} close={()=>show(null)} add={add} full={files.length>=8}/>}
  </>;
}
