import type { Goal } from './goal-workspaces.ts';
import type { ArtifactCatalogView } from './types.ts';

export type Choice={name:string;detail:string;text:string;action?:'file'|'context'|'model'};
export const shortcuts:Choice[]=[
  {name:'/file',detail:'添加附件',text:'',action:'file'},
  {name:'/context',detail:'查看上下文用量',text:'',action:'context'},
  {name:'/model',detail:'选择模型',text:'',action:'model'},
  {name:'/plan',detail:'拟一份计划',text:'请先梳理目标、步骤和验收标准，等我确认后再执行。\n'},
  {name:'/review',detail:'审阅并列出问题',text:'请审阅以下内容，按影响列出问题、依据和修改建议。\n'},
  {name:'/summarize',detail:'整理对话摘要',text:'请总结这次讨论，列出已确认的决定、待办与未决问题。'},
];
export function triggerAt(draft:string,start:number,end:number) {
  if(start!==end || start<0 || start>draft.length)return null;
  const prefix=draft.slice(0,start);
  const match=/(?:^|[\s，。！？、（(：:\p{Script=Han}])(@[^\s@/]{0,64})$/u.exec(prefix) ??
    /(?:^|\n)[ \t]*(\/[a-zA-Z]{0,24})$/.exec(prefix);
  if(!match)return null;
  const token=match[1];
  return {start:start-token.length,end,query:token.slice(1).toLowerCase(),mention:token[0]==='@'};
}
export function insertAt(draft:string,range:{start:number;end:number},value:string,limit:number) {
  const next=draft.slice(0,range.start)+value+draft.slice(range.end);
  return next.length>limit?null:{draft:next,caret:range.start+value.length};
}
function reference(name:string,detail:string,body:string):Choice {
  return {name,detail,text:'@【'+body.replace(/[\r\n\t【】]/g,' ')+'】 '};
}
export function workspaceChoices(goals:Goal[],workspace:string):Choice[] {
  const list:Choice[]=[];
  for(const goal of goals) {
    if(goal.workspace!==workspace)continue;
    list.push(reference(goal.name,'目标',goal.name+' · 目标 '+goal.goal));
    for(const bot of goal.bots)list.push(reference(bot.name,'Bot · '+goal.name,
      goal.name+' · Bot '+bot.name+' · '+bot.duty));
    for(const project of goal.projects)list.push(reference(project,'项目 · '+goal.name,goal.name+' · 项目 '+project));
  }
  return list;
}
export function fileChoices(names:string[],label:string) {
  return names.map(name=>reference(name,label,'文件 '+name));
}
export function catalogChoices(view:ArtifactCatalogView,session:string) {
  if(view.schema_version!==1 || view.session!==session ||
    view.artifacts.some(file=>file.schema_version!==1||file.scope!=='workbench-artifact:'+session))
    throw new Error('附件范围已变化');
  return fileChoices(view.artifacts.flatMap(file=>file.file_name?[file.file_name]:[]),'会话文件');
}
