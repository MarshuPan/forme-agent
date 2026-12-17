import { verifyArtifact } from './artifacts.ts';
import type { ComposerOptions, ComposerModel } from './composer.ts';
import type { ArtifactUploadReceipt } from './types.ts';

export type VisionSelection={binding:string;profile:string;files:File[]};
export type ImageOptions=Omit<ComposerOptions,'schema_version'>&{schema_version:2;vision_binding:string;images:string[]};

export function imageIssue(files:File[],model?:ComposerModel){
  if(!model?.vision_binding)return '当前模型不支持看图，可使用本地识别。';
  if(files.some(f=>!['image/jpeg','image/png'].includes(f.type)))return '看图支持 PNG 和 JPEG。';
  if(files.length>2||files.reduce((n,f)=>n+f.size,0)>4*1024*1024)return '每轮最多 2 张图片，合计不超过 4 MiB。';
  return '';
}
export async function imageReference(file:File,receipt:ArtifactUploadReceipt,session:string){
  if(receipt.schema_version!==1||!/^content:sha256:[a-f0-9]{64}$/.test(receipt.content_ref)||
    receipt.media_type!==file.type||receipt.file_name!==file.name)throw new Error('图片回执不匹配，已停止发送。');
  await verifyArtifact(file,receipt,session);
  return receipt.content_ref;
}
export function imageOptions(composer:ComposerOptions,selection:VisionSelection,images:string[]):ImageOptions{
  if(selection.profile!==composer.model||images.length!==selection.files.length||!images.length||
    new Set(images).size!==images.length)throw new Error('图片或模型发生变化，请重新选择。');
  return {...composer,schema_version:2,vision_binding:selection.binding,images};
}
