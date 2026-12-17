import create from 'tesseract.js-core/tesseract-core-lstm.js';
import engine from 'tesseract.js-core/tesseract-core-lstm.wasm?url';
import chinese from '@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz?url';
import english from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';
import { excerpt, PreviewError, textLimit } from './document-text.ts';
import { scanPages } from './scan-pages.ts';

const progress=(value:string)=>self.postMessage({kind:'progress',value});
async function asset(path:string,gzip=false){
  const url=new URL(path,self.location.href);
  if(url.origin!==self.location.origin)throw new Error();
  const result=await fetch(url,{credentials:'omit',redirect:'error'});
  if(!result.ok||!result.body)throw new Error();
  const data=await result.arrayBuffer();
  const bytes=new Uint8Array(data);
  if(gzip&&bytes[0]===31&&bytes[1]===139){
    const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return bytes;
}
async function start(file:File){
  if(file.size>4*1024*1024)throw new PreviewError('文件超过 4 MiB。');
  progress('正在加载本地中英文识别引擎…');
  const [module,zh,en]=await Promise.all([
    asset(engine).then(wasmBinary=>create({wasmBinary,print:()=>{},printErr:()=>{}})),
    asset(chinese,true),asset(english,true),
  ]);
  module.FS.writeFile('/chi_sim.traineddata',zh);
  module.FS.writeFile('/eng.traineddata',en);
  const api=new module.TessBaseAPI();
  try{
    if(api.Init('/','chi_sim+eng',1)!==0)throw new PreviewError('识别语言包不可用。');
    api.SetPageSegMode(6);
    let text='',truncated=false;
    for await(const {image,page,total} of scanPages(file)){
      progress('正在识别第 '+page+' / '+total+' 页…');
      const ptr=module._malloc(image.width*image.height);
      if(!ptr)throw new Error();
      try{
        const buffer=module.HEAPU8;
        for(let i=0,k=ptr;i<image.data.length;i+=4,k++){
          buffer[k]=(77*image.data[i]+150*image.data[i+1]+29*image.data[i+2])>>8;
        }
        api.SetImage(ptr,image.width,image.height,1,image.width);
        api.SetSourceResolution(200);
        const pageText=api.GetUTF8Text().trim().replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu,'$1');
        if(pageText)text+=(total>1?'第 '+page+' 页\n':'')+pageText+'\n\n';
      }finally{module._free(ptr);}
      truncated=page<total;
      if(text.length>textLimit)break;
    }
    if(!text.trim())throw new PreviewError('未识别出文字，请尝试更清晰的图片。');
    return excerpt(text,truncated);
  }finally{api.End();module.destroy(api);}
}
self.onmessage=async ({data})=>{
  if(data?.kind!=='ocr')return;
  try{self.postMessage({kind:'preview',result:await start(data.file)});}
  catch(error){self.postMessage({kind:'preview',error:error instanceof PreviewError? error.message:'识别失败，请检查文档格式或尝试更清晰的图片。'});}
};
