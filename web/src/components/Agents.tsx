// Cavalry (agents, the generals) and Infantry (sub-agents, the soldiers) in the conversation.
// A card takes the place of the send_cavalry / send_infantry row that sent the agent: rank, task,
// live state, its own work (folded), the files it owns and changed, its report, and a Stop button.
// A Cavalry card holds the cards of the Infantry it sent.
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, Hourglass, Loader2, OctagonX, Shield, Square, Swords, X } from 'lucide-react';
import type { AgentState } from '../api';
import { api } from '../api';
import { AGENT_TOOLS, isFinished, type AgentNode, type Item } from '../transcript';
import { groupTurns, type ToolItem } from '../group';
import { AnswerBlock, CommandsRow, ExploreRow, NoticeRow, ThinkingRow, ToolRow, fmtDuration, fmtTokens } from './blocks';
import { Markdown } from './Markdown';

export interface AgentsCtx { agents: Record<string, AgentNode>; order: string[]; sessionId: string | null; now?: number }
const Ctx = createContext<AgentsCtx>({ agents: {}, order: [], sessionId: null });
export const AgentsProvider = ({ value, children }: { value: AgentsCtx; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;
export const useAgents = () => useContext(Ctx);

export const RANK_LABEL = { cavalry: 'Cavalry', infantry: 'Infantry' } as const;
export const RankIcon = ({ rank, size = 16 }: { rank: AgentNode['rank']; size?: number }) =>
  rank === 'cavalry' ? <Shield size={size} aria-hidden /> : <Swords size={size} aria-hidden />;

const STATE: Record<AgentState, { label: string; tone: string; icon: ReactNode }> = {
  queued: { label: 'Queued', tone: 'text-muted border-border bg-sidebar', icon: <Hourglass size={12} /> },
  working: { label: 'Working', tone: 'text-gold-text border-gold/40 bg-gold-tint', icon: <Loader2 size={12} className="animate-spin" /> },
  waiting_for_rate: { label: 'Waiting for rate limit', tone: 'text-gold-text border-gold/40 bg-gold-tint', icon: <Hourglass size={12} /> },
  waiting_for_approval: { label: 'Needs your approval', tone: 'text-gold-text border-gold bg-gold-tint', icon: <Hourglass size={12} /> },
  done: { label: 'Done', tone: 'text-success border-success/30 bg-surface', icon: <Check size={12} /> },
  failed: { label: 'Failed', tone: 'text-danger border-danger/30 bg-danger-tint', icon: <X size={12} /> },
  stopped: { label: 'Stopped', tone: 'text-muted border-border bg-sidebar', icon: <OctagonX size={12} /> },
};

export function StateChip({ state }: { state: AgentState }) {
  const s = STATE[state] ?? STATE.working;
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] font-medium ${s.tone}`}>{s.icon}{s.label}</span>;
}

/** The agent's latest action, for a folded card: "Editing src/auth.ts". */
export function lastAction(node: AgentNode): string | null {
  for (let i = node.items.length - 1; i >= 0; i--) {
    const it = node.items[i];
    if (it.kind === 'tool') {
      const verb: Record<string, [string, string]> = {
        read_file: ['Reading', 'Read'], list_dir: ['Listing', 'Listed'], search: ['Searching', 'Searched'], write_file: ['Writing', 'Wrote'], append_file: ['Writing', 'Wrote'],
        edit_file: ['Editing', 'Edited'], move_file: ['Moving', 'Moved'], run_command: ['Running', 'Ran'], web_fetch: ['Fetching', 'Fetched'], web_search: ['Searching the web', 'Searched the web'],
        send_infantry: ['Sending Infantry', 'Sent Infantry'], use_skill: ['Loading skill', 'Loaded skill'],
      };
      const [busy, done] = verb[it.name] ?? [it.name, it.name];
      const subject = String(it.input.path ?? it.input.command ?? it.input.pattern ?? it.input.description ?? it.input.url ?? it.input.query ?? '').split('\n')[0];
      return `${it.endAt === null ? busy : done}${subject ? ` ${subject}` : ''}${it.endAt === null ? '…' : ''}`;
    }
    if (it.kind === 'thinking') return it.endAt === null ? 'Thinking…' : null;
    if (it.kind === 'assistant') return it.streaming ? 'Writing its report…' : null;
  }
  return null;
}

/** An agent's own transcript: the same rows as the conversation, with nested agent cards. */
export function AgentItems({ items, hideLastAnswer = false }: { items: Item[]; hideLastAnswer?: boolean }) {
  const turns = groupTurns(items);
  const lastAnswer = hideLastAnswer ? [...items].reverse().find((it) => it.kind === 'assistant')?.key : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      {turns.flatMap((t) => t.blocks).map((b) => {
        if (b.kind === 'explore') return <ExploreRow key={b.key} tools={b.tools} />;
        if (b.kind === 'commands') return <CommandsRow key={b.key} tools={b.tools} />;
        const it = b.item;
        switch (it.kind) {
          case 'thinking': return <ThinkingRow key={b.key} item={it} />;
          case 'tool': return <ToolOrAgent key={b.key} tool={it} />;
          case 'assistant': return it.key === lastAnswer ? null : <AnswerBlock key={b.key} item={it} />; // the final text is the report
          case 'notice': return <NoticeRow key={b.key} item={it} />;
          default: return null;
        }
      })}
    </div>
  );
}

/** A tool row, or the card of the agent a send_cavalry / send_infantry call sent. */
export function ToolOrAgent({ tool, awaiting = false }: { tool: ToolItem; awaiting?: boolean }) {
  const { agents } = useAgents();
  if (AGENT_TOOLS.has(tool.name)) {
    const node = Object.values(agents).find((a) => a.callId === tool.id);
    if (node) return <AgentCard node={node} tool={tool} />;
  }
  return <ToolRow tool={tool} awaiting={awaiting} />;
}

export function AgentCard({ node, tool }: { node: AgentNode; tool?: ToolItem }) {
  const { sessionId } = useAgents();
  const live = !isFinished(node.state);
  // Cavalry opens while it works, so you can follow it handing out tasks; Infantry stays folded.
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? (live && node.rank === 'cavalry');
  const [stopping, setStopping] = useState(false);
  const action = live ? lastAction(node) : null;
  const elapsed = (node.endAt ?? Date.now()) - node.startAt;
  const cavalry = node.rank === 'cavalry';
  const failedText = !live && node.state !== 'done' && tool?.content ? tool.content : null;

  return (
    <section aria-label={`${RANK_LABEL[node.rank]}: ${node.description}`}
      className={`rounded-card border bg-surface ${cavalry ? 'border-gold/40' : 'border-border'} ${node.state === 'waiting_for_approval' ? 'ring-2 ring-gold/40' : ''}`}>
      <button type="button" onClick={() => setOpen(!isOpen)} aria-expanded={isOpen}
        className="flex w-full items-center gap-3 rounded-card px-3 py-2.5 text-left hover:bg-sidebar">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${cavalry ? 'bg-gold-tint text-gold-text' : 'bg-sidebar text-muted'}`}><RankIcon rank={node.rank} /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={`text-[12px] font-semibold tracking-wide uppercase ${cavalry ? 'text-gold-text' : 'text-muted'}`}>{RANK_LABEL[node.rank]}</span>
            {!['cavalry', 'infantry', 'infantry-scout'].includes(node.agentType) && <span className="rounded-[6px] border border-border px-1.5 font-mono text-[11px] text-muted">{node.agentType}</span>}
            {node.rank === 'infantry' && node.access === 'read' && <span className="text-[12px] text-faint">read-only</span>}
          </span>
          <span className="block truncate text-[14px] font-medium text-text">{node.description}</span>
          {action && <span className="block truncate font-mono text-[12px] text-muted">{action}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <StateChip state={node.state} />
          <span className="font-mono text-[11px] text-faint">
            {fmtDuration(Math.max(0, elapsed))}{node.requests ? ` · ${node.requests} req` : ''}{node.stats ? ` · ${fmtTokens(node.stats.inTokens + node.stats.outTokens)} tok` : ''}
          </span>
        </span>
        {isOpen ? <ChevronDown size={16} className="shrink-0 text-faint" /> : <ChevronRight size={16} className="shrink-0 text-faint" />}
      </button>

      {(node.files.length > 0 || node.changedFiles.length > 0 || (live && sessionId)) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5 pl-[3.25rem] text-[12px]">
          {node.files.length > 0 && <span className="text-faint">{live ? 'Owns' : 'Owned'}</span>}
          {node.files.map((f) => <span key={f} className="rounded-[6px] border border-border bg-bg px-1.5 font-mono text-text">{f}</span>)}
          {!live && node.changedFiles.length > 0 && <span className="ml-1 text-success">· changed {node.changedFiles.length} file{node.changedFiles.length === 1 ? '' : 's'}</span>}
          {live && sessionId && (
            <button type="button" disabled={stopping}
              onClick={async () => { setStopping(true); try { await api.stopAgent(sessionId, node.id); } catch { setStopping(false); } }}
              className="ml-auto inline-flex items-center gap-1.5 rounded-control border border-border px-2 py-0.5 text-[12px] text-muted hover:border-danger/40 hover:text-danger disabled:opacity-50">
              <Square size={11} />{stopping ? 'Stopping…' : `Stop this ${cavalry ? 'general' : 'soldier'}`}
            </button>
          )}
        </div>
      )}

      {isOpen && (
        <div className="border-t border-border px-3 py-3">
          {node.prompt && <p className="mb-2 line-clamp-3 text-[13px] text-muted" title={node.prompt}>{node.prompt}</p>}
          <p className="mb-2 font-mono text-[11px] text-faint">{node.model}</p>
          {node.items.length ? <AgentItems items={node.items} hideLastAnswer={!live && !!node.report} /> : <p className="text-[13px] text-faint">{node.state === 'queued' ? 'Waiting for a free slot…' : 'Starting…'}</p>}
        </div>
      )}

      {!live && (node.report || failedText) && (
        <div className="border-t border-border px-4 py-3 text-[14px] leading-[1.65]">
          <p className="mb-1 text-[12px] font-semibold tracking-wide text-muted uppercase">{node.state === 'done' ? 'Report' : node.state === 'stopped' ? 'Stopped' : 'Failed'}</p>
          <Markdown text={node.report ?? failedText ?? ''} />
        </div>
      )}

    </section>
  );
}

/** "Cavalry: refactor auth · 2 Infantry working · 1 queued", or null when no agent is active. */
export function forcesSummary(agents: Record<string, AgentNode>, order: string[]): string | null {
  const live = order.map((id) => agents[id]).filter((a) => a && !isFinished(a.state));
  if (!live.length) return null;
  const cav = live.filter((a) => a.rank === 'cavalry' && a.state !== 'queued');
  const inf = live.filter((a) => a.rank === 'infantry' && a.state !== 'queued');
  const queued = live.filter((a) => a.state === 'queued').length;
  const rate = live.some((a) => a.state === 'waiting_for_rate');
  const parts = [
    cav.length === 1 ? `Cavalry: ${cav[0].description}` : cav.length ? `${cav.length} Cavalry working` : null,
    inf.length === 1 && !cav.length ? `Infantry: ${inf[0].description}` : inf.length ? `${inf.length} Infantry working` : null,
    queued ? `${queued} queued` : null,
    rate ? 'waiting for the rate limit' : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

/** The live tree for the side panel's Forces section. */
export function ForcesTree({ agents, order }: { agents: Record<string, AgentNode>; order: string[] }) {
  const nodes = order.map((id) => agents[id]).filter(Boolean);
  if (!nodes.length) return <p className="text-[13px] text-muted">No Cavalry or Infantry sent yet. The model sends them when work splits into parts.</p>;
  const roots = nodes.filter((n) => !n.parentId || !agents[n.parentId]);
  const children = (id: string) => nodes.filter((n) => n.parentId === id);
  const row = (n: AgentNode, depth: number): ReactNode => (
    <li key={n.id}>
      <div className="flex items-center gap-2 py-1" style={{ paddingLeft: depth * 18 }}>
        <span className={n.rank === 'cavalry' ? 'text-gold-text' : 'text-muted'}><RankIcon rank={n.rank} size={14} /></span>
        <span className="min-w-0 flex-1 truncate text-[13px]">{n.description}</span>
        <StateChip state={n.state} />
      </div>
      {children(n.id).length > 0 && <ul>{children(n.id).map((c) => row(c, depth + 1))}</ul>}
    </li>
  );
  return <ul aria-label="Forces">{roots.slice(-20).map((n) => row(n, 0))}</ul>;
}
