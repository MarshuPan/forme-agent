export type Excerpt={text:string;truncated:boolean};
export const textLimit=32000;
export class PreviewError extends Error {}
export function excerpt(text:string,truncated=false):Excerpt {
  const clean=text.replaceAll('\0','').trim();
  if(!clean)throw new PreviewError('未读到可提取的文字。扫描件需要先做文字识别。');
  return {text:clean.slice(0,textLimit).replace(/[\uD800-\uDBFF]$/,''),truncated:truncated||clean.length>textLimit};
}
export type PreviewType='image'|'pdf'|'docx'|'xlsx'|'text';
export function previewType(file:File):PreviewType|null {
  if(/^image\/(png|jpeg|gif|webp)$/i.test(file.type))return 'image';
  const ext=file.name.split('.').at(-1)?.toLowerCase();
  if(ext==='pdf'||ext==='docx'||ext==='xlsx')return ext;
  if(file.type.startsWith('text/')||/\.(txt|md|csv|json|log|tsv)$/i.test(file.name))return 'text';
  return null;
}
export function companionFile(file:File,result:Excerpt) {
  const base=Array.from(file.name.replace(/[/\\:\x00-\x1f]/g,'_')).slice(0,32).join('');
  const label=result.truncated?'节选':'文字摘录';
  return new File([label+' · '+base+'\n\n',result.text],base+'.'+label+'.txt',
    {type:'text/plain',lastModified:file.lastModified});
}
