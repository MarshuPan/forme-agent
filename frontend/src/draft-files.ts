export function addDraftFiles(previous:File[],incoming:File[]) {
  const files=previous.slice();
  const rejected:string[]=[];
  for(const file of incoming){
    if(!file.name.trim() || file.size<1 || file.size>4*1024*1024) {
      rejected.push(file.name+' 为空或超过 4 MiB');continue;
    }
    if(files.some(other=>other===file || other.name===file.name && other.size===file.size &&
      other.lastModified===file.lastModified && other.type===file.type)){
      rejected.push(file.name+' 已在草稿中');continue;
    }
    if(files.length>=8){rejected.push('每条消息最多 8 个附件');break;}
    files.push(file);
  }
  return {files,error:rejected.join('，')};
}

export function quotedDraft(value:string, draft:string, limit:number) {
  const quote=value.trim().split(/\r?\n/).map(line=>'> '+line).join('\n');
  const next=quote+'\n\n'+draft;
  return next.length<=limit?next:null;
}
