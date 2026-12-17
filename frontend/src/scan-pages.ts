import { PreviewError } from './document-text.ts';

const maxPixels=4000000;
export function fit(width:number,height:number) {
  if(!(width>=1&&height>=1&&Number.isFinite(width*height)))throw new PreviewError('图像尺寸无效。');
  return Math.min(2,3200/Math.max(width,height),Math.sqrt(maxPixels/(width*height)));
}
function canvasFor(width:number,height:number) {
  const canvas=new OffscreenCanvas(Math.max(1,Math.floor(width)),Math.max(1,Math.floor(height)));
  const context=canvas.getContext('2d',{willReadFrequently:true})!;
  context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
  return {canvas,context};
}
type Surface=ReturnType<typeof canvasFor>;
class PdfSurfaces {
  getNoAlphaContext(canvas:OffscreenCanvas){return canvas.getContext('2d',{alpha:false,willReadFrequently:true});}
  create(width:number,height:number){
    if(width*height>16000000||width>16384||height>16384)throw new PreviewError('PDF 内嵌图片过大。');
    return canvasFor(width,height);
  }
  reset(surface:Surface,width:number,height:number){Object.assign(surface,this.create(width,height));}
  destroy(surface:Surface){surface.canvas.width=surface.canvas.height=0;}
}
function capture({canvas,context}:Surface){
  const image=context.getImageData(0,0,canvas.width,canvas.height);
  canvas.width=canvas.height=0;
  return image;
}
export async function* scanPages(file:File){
  if(file.type.startsWith('image/')){
    const bitmap=await createImageBitmap(file);
    try{
      const {width,height}=bitmap;
      if(width*height>24000000)throw new PreviewError('图片超过 2400 万像素，请缩小后再识别。');
      const scale=fit(width,height);
      const surface=canvasFor(width*scale,height*scale);
      surface.context.drawImage(bitmap,0,0,surface.canvas.width,surface.canvas.height);
      yield {image:capture(surface),page:1,total:1};
    }finally{bitmap.close();}
    return;
  }
  const {getDocument}=await import('unpdf/pdfjs');
  const job=getDocument({data:new Uint8Array(await file.arrayBuffer()),CanvasFactory:PdfSurfaces,
    useSystemFonts:false,useWorkerFetch:false,useWasm:false,disableFontFace:true,disableAutoFetch:true,
    disableStream:true,disableRange:true,enableXfa:false,maxImageSize:16000000,verbosity:0});
  try{
    const doc=await job.promise;
    for(let i=1;i<=Math.min(doc.numPages,5);i++){
      const page=await doc.getPage(i);
      const size=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:fit(size.width,size.height)});
      const surface=canvasFor(viewport.width,viewport.height);
      await page.render({viewport,canvas:surface.canvas as unknown as HTMLCanvasElement,
        canvasContext:surface.context as unknown as CanvasRenderingContext2D}).promise;
      yield {image:capture(surface),page:i,total:doc.numPages};
      page.cleanup();
    }
  }finally{await job.destroy();}
}
