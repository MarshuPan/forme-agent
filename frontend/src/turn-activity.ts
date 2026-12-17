import { isRecord, type BrainEvent } from './types.ts';

import { terminalText } from './terminal-text.ts';

type Phase = 'proposed'|'waiting'|'allowed'|'running'|'done'|'failed'|'denied'|'unknown'|'cancelled'|'verified';
export const phaseText: Record<Phase,string> = {
  proposed:'已请求', waiting:'等待审批', allowed:'已批准', running:'执行中', done:'已完成',
  failed:'失败', denied:'未获允许', unknown:'结果待核实', cancelled:'已停止', verified:'验证通过',
};
export type Step = { id:string; title:string; phase:Phase; command:string; terminal:boolean;
  styled?:string; output:string; detail:string; clipped:boolean; backend:string; started?:number; ended?:number };
const str = (v:unknown) => typeof v==='string' ? v : '';
const shell = (backend:string) => ['Shell','Pty'].includes(backend);
const strip = terminalText;
function prompt(args:unknown) {
  if (!isRecord(args)) return '';
  if (isRecord(args.Shell) || isRecord(args.Pty)) return prompt(args.Shell ?? args.Pty);
  const cmd = args.command ?? args.cmd ?? args.program;
  const argv = Array.isArray(cmd) ? cmd : [cmd,...(Array.isArray(args.args)?args.args:[])];
  return strip(argv.map(str).filter(Boolean).join(' ')).slice(0,2000);
}

// Associate each proposal with its plan in proposal order. All output and terminal
// events are joined by intent, never by adjacency or by the displayed title.
export function turnSteps(events: BrainEvent[]) {
  const rows:Step[] = [];
  const actions = new Map<string,Step>(), approvals = new Map<string,Step>();
  const proposals:Step[] = [];
  for(const event of events) {
    const {kind,payload,event_id:id,ts_unix_ms:at} = event;
    const x = isRecord(payload) && payload[kind];
    if(!isRecord(x)) continue;
    const intent = str(x.intent_id), backend = str(x.backend), approval = str(x.approval_id);
    const create = (title:string,phase:Phase):Step => {
      const step = {id,title,phase,command:'',terminal:shell(backend),output:'',detail:'',clipped:false,backend,started:at};
      rows.push(step); return step;
    };
    const pending = proposals.at(-1);
    if(kind==='ToolCallProposed') {
      const proposal = create(str(x.tool)||'工具调用','proposed');
      proposal.command = prompt(x.args);
      if(isRecord(x.args) && isRecord(x.args.File) && x.args.File.operation==='Read') {
        const path = strip(str(x.args.File.path));
        proposal.title = path ? '读取 ' + path.split(/[\\/]/).at(-1) : '读取文件';
      }
      proposals.push(proposal);
    } else if(kind==='ToolPolicyEvaluated' && pending && x.decision==='Deny') {
      pending.phase='denied'; pending.detail = str(x.reason);
    } else if(kind==='ApprovalRequested' && approval) {
      const step = pending ?? create('审批请求','waiting');
      step.phase='waiting';step.detail=str(x.action_summary)||str(x.scope);
      approvals.set(approval,step);
    } else if(kind==='ApprovalResolved') {
      const step=approvals.get(approval);
      if(step) step.phase=x.outcome==='Granted'?'allowed':'denied';
    } else if(kind==='ActionPlanned' && intent) {
      const step = approvals.get(str(x.approval_ref)) ?? proposals[0] ?? create(backend||'执行动作','proposed');
      if (step === proposals[0]) proposals.shift();
      step.backend=backend;step.terminal=shell(backend);
      step.detail=str(x.scope);actions.set(intent,step);
    } else if(kind==='ActionStarted' && intent) {
      const step=actions.get(intent) ?? create(backend||'执行动作','running');
      step.phase='running';step.started=at;step.backend=backend;step.terminal=shell(backend);
      actions.set(intent,step);
    } else if(kind==='ActionOutputDelta') {
      const step=actions.get(intent);
      if(!step || step.phase!=='running' || step.backend!==backend) continue;
      const next=step.output+str(x.delta);
      step.clipped ||= next.length>65536 || x.truncated===true;
      step.output=next.slice(-65536);
    } else if(['ActionCompleted','ActionFailed','ActionDenied','ActionOutcomeUnknown','ActionCancelled'].includes(kind)) {
      const step=actions.get(intent) ?? (kind==='ActionDenied'?pending:null) ?? create(backend||'执行动作','proposed');
      step.phase=kind==='ActionCompleted'?'done':kind==='ActionFailed'?'failed':kind==='ActionDenied'?'denied':
        kind==='ActionOutcomeUnknown'?'unknown':'cancelled';
      step.ended=at;
      step.detail=str(x.remote_receipt)||str(x.failure_ref)||str(x.probe_hint)||str(x.reason)||str(x.result_ref)||step.detail;
      if(intent) actions.set(intent,step);
      if(step===pending) proposals.pop();
    } else if(kind==='TurnComplete') {
      for (const step of proposals.splice(0)) if (step.phase==='proposed') step.phase='cancelled';
    } else if(['RunAborted','RunFailed','RunLimited'].includes(kind)) {
      for(const step of rows) {
        if(['proposed','allowed','waiting'].includes(step.phase)) step.phase='cancelled';
        if(step.phase==='running') step.phase='unknown';
      }
    } else if(kind==='VerificationFinished' && x.outcome!=='Pass') {
      const check=create('验证未通过','failed');check.detail=str(x.verifier_kind);
    }
  }
  for(const step of rows) {
    if(step.terminal) step.styled = terminalText(step.output, true);
    step.output=strip(step.output);
    if(!step.terminal) step.command='';
  }
  return rows;
}
