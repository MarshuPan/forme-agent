import { excerpt, PreviewError, type PreviewType } from './document-text.ts';

self.onmessage=async ({data}:{data:{file:File;kind:PreviewType}})=>{
  const {file,kind}=data;
  try{
    if(file.size>4*1024*1024)throw new PreviewError('文件超过 4 MiB。');
    const bytes=new Uint8Array(await file.arrayBuffer());
    const result=kind==='pdf'?await (await import('./pdf-text.ts')).pdfText(bytes):
      kind==='docx'||kind==='xlsx'?(await import('./office-text.ts')).officeText(bytes,kind):
      excerpt(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    self.postMessage({kind:'preview',result});
  }catch(error){
    self.postMessage({kind:'preview',error:error instanceof PreviewError?error.message:'文件格式或编码不受支持，无法提取文字。'});
  }
};
