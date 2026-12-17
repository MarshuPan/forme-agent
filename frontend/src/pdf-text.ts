import { getDocument } from 'unpdf/pdfjs';
import { excerpt, PreviewError, textLimit } from './document-text.ts';

export async function pdfText(data:Uint8Array){
  if(data.length>4*1024*1024)throw new PreviewError('文件超过 4 MiB。');
  const loading=getDocument({data,disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,
    useWasm:false,isOffscreenCanvasSupported:false,isImageDecoderSupported:false,enableXfa:false,
    disableAutoFetch:true,disableStream:true,disableRange:true,verbosity:0});
  try{
    const doc=await loading.promise;
    let out='';
    const pages=Math.min(32,doc.numPages);
    for(let number=1;number<=pages;number++){
      const page=await doc.getPage(number);
      const content=await page.getTextContent();
      for(const part of content.items){
        if('str' in part)out+=part.str+(part.hasEOL?'\n':' ');
        if(out.length>textLimit)return excerpt(out,true);
      }
      page.cleanup();
      out+='\n';
    }
    return excerpt(out,pages<doc.numPages);
  }catch(error){
    if(error instanceof PreviewError)throw error;
    throw new PreviewError('无法读取 PDF，请检查文件是否损坏或加密。');
  }finally{await loading.destroy();}
}
