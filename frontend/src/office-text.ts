import { Unzip, UnzipInflate } from 'fflate';
import { SaxesParser } from 'saxes';
import { excerpt, PreviewError, textLimit } from './document-text.ts';

const limit=8*1024*1024;
function oversized():never {throw new PreviewError('文档内容过大或结构太复杂，请拆分后重试。');}
function invalid():never {throw new PreviewError('无法读取此 Office 文件，请检查文件格式或移除加密。');}

// Stream only paragraph and cell XML. No macros, styles, relationships or external resources.
function parts(data:Uint8Array,word:boolean) {
  const found=new Map<string,string>();
  const names=new Set<string>();
  let size=0,count=0;
  const zip=new Unzip(entry=>{
    if(++count>1024)oversized();
    const path=entry.name;
    if(path.includes('..')||path.startsWith('/')||path.includes('\\'))invalid();
    if(word?path!=='word/document.xml':!/^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/.test(path))return;
    if(names.has(path))invalid();
    names.add(path);
    if(names.size>65||(entry.originalSize??0)>limit-size)oversized();
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let value='';
    entry.ondata=(error,bytes,final)=>{
      if(error)invalid();
      size+=bytes.length;
      if(size>limit)oversized();
      value+=decoder.decode(bytes,{stream:!final});
      if(final)found.set(path,value);
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  for(let i=0;i<data.length;i+=4096)zip.push(data.subarray(i,i+4096),i+4096>=data.length);
  if(!names.size||found.size!==names.size)invalid();
  return found;
}
const local=(name:string)=>name.split(':').at(-1)!;
function walk(xml:string,open:(tag:string,attrs:Record<string,string>)=>void,
              text:(tag:string,data:string)=>void,close:(tag:string)=>void){
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))invalid();
  const parser=new SaxesParser({xmlns:false});
  const stack:string[]=[];
  let nodes=0;
  parser.on('doctype',invalid);
  parser.on('opentag',tag=>{
    if(stack.length>=96||++nodes>200000)oversized();
    const key=local(tag.name);
    stack.push(key);
    open(key,tag.attributes);
  });
  const chars=(value:string)=>text(stack.at(-1)??'',value);
  parser.on('text',chars);
  parser.on('cdata',chars);
  parser.on('closetag',()=>close(stack.pop()!));
  parser.write(xml).close();
}
function paragraphs(xml:string){
  let out='';
  walk(xml,tag=>{
    if(tag==='tab')out+='\t';
    if(tag==='br')out+='\n';
  },(tag,value)=>{if(tag==='t')out+=value;},tag=>{
    if(tag==='p')out+='\n';
  });
  return excerpt(out);
}
function cells(files:Map<string,string>){
  const strings:string[]=[];
  const shared=files.get('xl/sharedStrings.xml');
  let value='';
  if(shared)walk(shared,tag=>{if(tag==='si')value='';},(tag,part)=>{if(tag==='t')value+=part;},
    tag=>{if(tag==='si')strings.push(value);});
  let out='';
  const sheets=[...files.keys()].filter(name=>name.includes('worksheets/')).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  if(!sheets.length)invalid();
  for(const path of sheets){
    let type='',address='',sheet='';
    walk(files.get(path)!,(tag,attrs)=>{
      if(tag==='c'){
        type=attrs.t??'n';address=attrs.r??'';value='';
        if(address&&!/^[A-Z]{1,3}\d{1,7}$/.test(address))invalid();
      }
    },(tag,part)=>{
      if(tag==='v'||(tag==='t'&&type==='inlineStr'))value+=part;
    },tag=>{
      if(sheet.length>textLimit)return;
      if(tag==='row')sheet+='\n';
      if(tag!=='c'||!value)return;
      if(type==='s'){
        if(!/^\d+$/.test(value)||strings[Number(value)]===undefined)invalid();
        value=strings[Number(value)];
      }
      if(type==='b')value=value==='1'?'TRUE':'FALSE';
      sheet+=(address?address+' ':'')+value+'\t';
    });
    if(sheet.trim())out+='\n['+path.slice(14,-4)+']\n'+sheet.trim()+'\n';
    if(out.length>textLimit)return excerpt(out,true);
  }
  return excerpt(out);
}
export function officeText(data:Uint8Array,kind:'docx'|'xlsx'){
  try{
    if(data.length>4*1024*1024)oversized();
    const files=parts(data,kind==='docx');
    return kind==='docx'?paragraphs(files.get('word/document.xml')!):cells(files);
  }catch(error){if(error instanceof PreviewError)throw error;return invalid();}
}
