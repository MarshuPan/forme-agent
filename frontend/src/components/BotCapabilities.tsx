import { useEffect, useState } from 'react';
import { ArrowUpRight, BookOpen, Check, CircleAlert, CircleSlash, History, Link2, Puzzle, RefreshCw, Wrench } from 'lucide-react';
import type { WorkbenchClient } from '../api/client.ts';
import type { Goal, Role } from '../goal-workspaces.ts';
import type { AssignmentView } from '../assignments.ts';
import type { HistoryProps } from './AssignmentHistory.tsx';
import { belongsToBot, categories, readCatalog, readEvidence, type Catalog, type Fact } from '../bot-capabilities.ts';

type Props = { api: WorkbenchClient; goal: Goal; role: Role; activity: HistoryProps; locked: boolean };
const icons = [BookOpen, Wrench, Puzzle, Link2];

function SharedCatalog({ api, workspace }: { api: WorkbenchClient; workspace: string }) {
  const [category, choose] = useState<typeof categories[number]>('技能');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [retry, reload] = useState(0);
  const [issue, setIssue] = useState(false);
  useEffect(() => {
    let active = true;
    setCatalog(null); setIssue(false);
    void readCatalog(api, workspace).then((next) => { if (active) setCatalog(next); })
      .catch(() => { if (active) setIssue(true); });
    return () => { active = false; };
  }, [api, workspace, retry]);
  const current = catalog?.sections.find((s) => s.category === category);
  return <div className="bot-catalog">
    <div className="goal-bar"><h2>共享配置</h2><small>{workspace}</small>
      <button className="tool" title="刷新共享配置" aria-label="刷新共享配置" disabled={!catalog && !issue}
        onClick={() => reload((v) => v + 1)}><RefreshCw /></button>
    </div>
    <div className="catalog-filter" role="group" aria-label="配置类别">
      {categories.map((name, index) => {
        const Icon = icons[index];
        return <button key={name} onClick={() => choose(name)} aria-pressed={name === category}><Icon />{name}</button>;
      })}
    </div>
    {issue ? <p role="alert">配置归属未核实，请刷新。</p> : !catalog ? <p role="status">读取共享配置中…</p> :
      !current ? <p role="status">{category}配置暂不可读</p> :
      <>
        <div className="goal-bar"><small>配置版本 {current.revision}{current.pending && ' · 待重启'}</small>
          <small>{current.entries.filter((e) => e.enabled).length} / {current.entries.length} 已启用</small></div>
        {!current.entries.length && <p className="history-empty">此范围暂无{category}配置</p>}
        <ul className="catalog-list">
          {current.entries.map(({ name, scope, enabled, details }, index) =>
            <li key={index}><div><strong>{name}</strong><small>{scope}</small>
              {category === 'MCP 工具' ? details.length > 0 ?
                <details><summary>工具清单 · {details.length}</summary>{details.map((tool) => <code key={tool}>{tool}</code>)}</details>
                : <small>工具清单为空</small> : details.length > 0 && <span>{details.join(' · ')}</span>}
            </div><small>{enabled ? '已启用' : '已停用'}</small></li>)}
        </ul>
      </>}
  </div>;
}

function RunFacts({ api, goal, role, row }: Pick<Props, 'api' | 'goal' | 'role'> & { row: AssignmentView }) {
  const [facts, setFacts] = useState<Fact[] | null>(null);
  const [error, setError] = useState(false);
  const run = row.run?.run;
  const seq = row.run?.last_stream_seq;
  const [showAll, expand] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setFacts(null); setError(false);
    void readEvidence(api, goal, role, row, controller.signal).then((value) => {
      if (!controller.signal.aborted) setFacts(value.facts);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [api, goal, role, run, seq]);
  if (error) return <p role="alert">运行记录未核实，请刷新交办。</p>;
  if (!facts) return <p role="status">读取运行记录中…</p>;
  if (!facts.length) return <p className="history-empty">本轮暂无技能加载、审批或工具动作记录</p>;
  return <>
    <ol className="fact-list">
      {(showAll ? facts : facts.slice(-10)).map((fact) => {
        const Icon = fact.tone === 'blocked' ? CircleSlash : fact.tone === 'attention' ? CircleAlert : fact.tone === 'completed' ? Check : null;
        return <li key={fact.seq}><small>#{fact.seq}</small><strong>{Icon && <Icon size={15} />}{fact.text}</strong><span>{fact.label}</span></li>;
      })}
    </ol>
    {facts.length > 10 && <button className="text-button" aria-expanded={showAll} onClick={() => expand(!showAll)}>
      {showAll ? '仅看最近 10 条' : '查看全部 ' + facts.length + ' 条'}</button>}
  </>;
}

export function BotCapabilities({ api, goal, role, activity, locked }: Props) {
  const [selected, select] = useState('');
  const [refresh, update] = useState(0);
  const { history, resume } = activity;
  const rows = history.views.filter((row) => belongsToBot(row, goal, role));
  const current = selected ? rows.find((r) => r.item.session === selected) : rows[0];
  return <div className="bot-capabilities">
    <SharedCatalog api={api} workspace={goal.workspace} />
    <section>
      <div className="goal-bar"><h2><History />交办 · 最近一轮</h2>
        <button className="tool" disabled={history.busy} title="刷新运行记录" aria-label="刷新运行记录"
          onClick={async () => { await history.reload(); update((v) => v + 1); }}><RefreshCw /></button>
      </div>
      {history.issue ? <p role="alert">交办目录读取失败</p> : history.loading ? <p role="status">读取交办中…</p> :
        !rows.length ? <p className="history-empty">暂无交办</p> :
        <>
          <div className="goal-bar fact-select">
            <select aria-label="选择交办" value={current?.item.session ?? ''} onChange={(e) => select(e.target.value)}>
              {!current && <option disabled value="">重新选择交办</option>}
              {rows.map((row) => <option key={row.item.session} value={row.item.session}>
                {row.session.title} · {row.item.target.project ?? '独立交办'} · {row.state}
              </option>)}
            </select>
            {current && <button className="secondary-button" onClick={() => resume(current)} disabled={locked}>原对话<ArrowUpRight /></button>}
          </div>
          {current && (current.run ? <RunFacts key={JSON.stringify([current.item.session, current.item.run, refresh])}
            api={api} goal={goal} role={role} row={current} /> : <p role="status">{current.state}</p>)}
        </>}
    </section>
  </div>;
}
