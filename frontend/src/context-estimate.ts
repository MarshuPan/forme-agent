// Deliberately approximate. Provider usage remains authoritative.
export function roughTokens(value:string) {
  let units=0;
  for(const symbol of value)units+=symbol.charCodeAt(0)<128?1:4;
  return Math.ceil(units/4);
}
export async function attachmentEstimate(files:File[]) {
  let tokens=0,read=0;
  for(const file of files){
    if(file.size>256*1024||!(/\.(txt|md|json|csv|tsv|log|js|ts|py|rs|yaml|toml)$/i.test(file.name)||file.type.startsWith('text/')))continue;
    try{
      const value=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      if(value.includes('\0'))continue;
      tokens+=roughTokens(value);
      read++;
    }catch{ /* unreadable files are not counted */ }
  }
  return {tokens,read};
}
