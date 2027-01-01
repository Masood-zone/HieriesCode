// The side panel (08, 18): Session, Changes, Plan and Files tabs. Docked on wide windows, an overlay
// on narrow ones (11). Edits are already on disk, so the only action on changes is revert (rewind).
import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, FileText, Folder, Loader2, RotateCcw, X } from 'lucide-react';
import type { Mode, RateState, SessionInfo, Todo } from '../api';
import { isFinished, type AgentNode, type Item } from '../transcript';
import { ForcesTree } from './Agents';
import { changedFiles, filesRead, latestPlan, type ChangedFile } from '../changes';
import { Diff } from './Diff';
import { SideSlide } from './Motion';
import { Markdown } from './Markdown';
import { ModePill } from './ModePill';
import { fmtTokens } from './blocks';
import { modelLabel } from './ModelPicker';
import { platform } from '../platform';

export type PanelTab = 'session' | 'changes' | 'plan' | 'files';
const TABS: { id: PanelTab; label: string }[] = [
  { id: 'session', label: 'Session' }, { id: 'changes', label: 'Changes' }, { id: 'plan', label: 'Plan' }, { id: 'files', label: 'Files' },
];

export interface SidePanelProps {
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  onClose: () => void;
  overlay: boolean;
  info: SessionInfo;
  items: Item[];
  /** Cavalry and Infantry, and the shared request queue (from "rate" events while a reply runs). */
  agents?: Record<string, AgentNode>;
  agentOrder?: string[];
  rate?: RateState | null;
  todos: Todo[];
  mode: Mode | null;
  running: boolean;
  busy: string | null;
  onMode: (m: Mode) => void;
  onOpenModel: () => void;
  onCompact: () => Promise<void>;
  onRevertAll: () => void;
}

export function SidePanel(props: SidePanelProps) {
  const { tab, onTab, onClose, overlay, items } = props;
  const changes = useMemo(() => changedFiles(items), [items]);
  return (
    <SideSlide className={`flex w-[400px] shrink-0 flex-col border-l border-border bg-bg ${overlay ? 'absolute inset-y-0 right-0 z-40 shadow-composer' : ''}`}>
      <div className="flex items-center border-b border-border px-3">
        <div role="tablist" aria-label="Panel" className="flex flex-1 gap-1">
          {TABS.map((t) => (
            <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} onClick={() => onTab(t.id)}
              className={`border-b-2 px-3 py-3.5 text-[14px] font-medium ${tab === t.id ? 'border-text text-text' : 'border-transparent text-muted hover:text-text'}`}>
              {t.label}{t.id === 'changes' && changes.length > 0 && <span className="ml-1.5 rounded-full bg-gold-tint px-1.5 text-[11px] text-gold-text">{changes.length}</span>}
            </button>
          ))}
        </div>
        <button type="button" onClick={onClose} aria-label="Close panel" className="rounded-control p-1.5 text-muted hover:bg-sidebar hover:text-text"><X size={16} /></button>
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'session' && <SessionTab {...props} changes={changes} />}
        {tab === 'changes' && <ChangesTab changes={changes} running={props.running} onRevertAll={props.onRevertAll} />}
        {tab === 'plan' && <PlanTab items={items} todos={props.todos} />}
        {tab === 'files' && <FilesTab items={items} />}
      </div>
    </SideSlide>
  );
}

const Section = ({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) => (
  <section className="border-b border-border px-5 py-4 last:border-b-0">
    <div className="mb-3 flex items-center justify-between"><h2 className="font-display text-[16px] font-semibold">{title}</h2>{right}</div>
    {children}
  </section>
);

function Meter({ value, tone = 'bg-text' }: { value: number; tone?: string }) {
  return <div className="h-1.5 overflow-hidden rounded-full bg-border"><div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.min(100, Math.max(1, value * 100))}%` }} /></div>;
}

function SessionTab({ info, todos, mode, running, busy, onMode, onOpenModel, onCompact, changes, agents = {}, agentOrder = [], rate = null }: SidePanelProps & { changes: ChangedFile[] }) {
  const u = info.usage;
  // The live "rate" event wins while a reply runs; the summary's numbers otherwise.
  const used = running && rate ? rate.used : u.requestsLastMinute;
  const waiting = running && rate ? rate.waiting : u.rateWaiting ?? 0;
  const byWho = (running && rate ? rate.byWho : u.rateByWho) ?? null;
  const liveAgents = agentOrder.filter((id) => agents[id] && !isFinished(agents[id].state)).length;
  const [err, setErr] = useState<string | null>(null);
  const share = u.contextTokens / u.contextWindow;
  const model = info.model.slice(info.model.indexOf(':') + 1);
  const cachedPct = u.inTokens ? Math.round((u.cachedTokens / u.inTokens) * 100) : 0;
  return (
    <>
      <Section title="Context" right={
        <button type="button" disabled={running || !!busy} onClick={async () => { setErr(null); try { await onCompact(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } }}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-gold-text disabled:opacity-40">
          {busy === 'compacting' && <Loader2 size={13} className="animate-spin" />}{busy === 'compacting' ? 'Compacting…' : 'Compact now'}
        </button>}>
        <Meter value={share} tone={share >= u.compactAt ? 'bg-danger' : 'bg-text'} />
        <p className="mt-2 flex justify-between text-[13px]"><span>{fmtTokens(u.contextTokens)} of {fmtTokens(u.contextWindow)}{u.contextWindowKnown ? '' : ' (assumed)'} tokens</span><span className="text-muted">{Math.round(share * 100)}%</span></p>
        <p className="mt-1 text-[12px] text-muted">{u.autoCompact ? `Older messages are summarised automatically at ${Math.round(u.compactAt * 100)}%.` : 'Automatic summarising is off (Settings).'}</p>
        {err && <p role="alert" className="mt-1 text-[12px] text-danger">{err}</p>}
      </Section>
      <Section title="Mode and model">
        <div className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface p-2">
          {mode && <ModePill mode={mode} onChange={onMode} />}
          <button type="button" onClick={onOpenModel} className="truncate text-[14px] font-medium hover:underline">{modelLabel(model)} · {info.provider?.name}</button>
        </div>
        <p className="mt-2 text-[13px] text-muted">Effort: {info.effort ?? 'model default'} · Thinking {info.thinking ? (info.autoThinking ? 'on (skipped for quick edits)' : 'on') : 'off'}</p>
      </Section>
      {agentOrder.length > 0 && (
        <Section title="Forces" right={<span className="text-[12px] text-muted">{liveAgents ? `${liveAgents} working` : `${agentOrder.length} sent`}</span>}>
          <ForcesTree agents={agents} order={agentOrder} />
        </Section>
      )}
      {todos.length > 0 && (
        <Section title="Tasks">
          <ul className="space-y-1.5 text-[14px]">
            {todos.map((t, i) => (
              <li key={i} className="flex items-start gap-2.5">
                <span className="mt-[3px] shrink-0">
                  {t.status === 'completed' ? <Check size={15} className="text-faint" />
                    : t.status === 'in_progress' ? <Loader2 size={15} className={running ? 'animate-spin text-gold' : 'text-gold'} />
                    : <span className="block h-[15px] w-[15px] rounded-[4px] border border-faint" />}
                </span>
                <span className={t.status === 'completed' ? 'text-faint line-through' : ''}>{t.content}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {changes.length > 0 && (
        <Section title="Changed files">
          <ul className="space-y-1">
            {changes.map((f) => (
              <li key={f.path} className="flex items-center justify-between gap-3 font-mono text-[13px]">
                <span className="truncate">{f.path}</span>
                <span className="shrink-0"><span className="text-success">+{f.added}</span> <span className="text-danger">−{f.removed}</span></span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="This session">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px]">
          <Stat label="Requests" value={String(u.requests)} />
          <Stat label="Input" value={fmtTokens(u.inTokens)} note={u.inTokens ? `${cachedPct}% from cache` : undefined} />
          <Stat label="Output" value={fmtTokens(u.outTokens)} />
          <Stat label="First token" value={u.ttftMs !== null ? `${(u.ttftMs / 1000).toFixed(1)}s` : '—'} />
          <Stat label="Speed" value={u.tokensPerSec !== null ? `${Math.round(u.tokensPerSec)} tok/s` : '—'} />
          <Stat label="Retries" value={String(u.retries)} />
          <Stat label="Fallbacks" value={String(u.fallbacks)} />
        </dl>
        {u.rpm && (
          <div className="mt-4">
            <p className="mb-1.5 flex justify-between text-[12px] text-muted">
              <span>Requests this minute: {used} of {u.rpm}</span>
              {waiting > 0 && <span className="text-gold-text">{waiting} waiting</span>}
            </p>
            <Meter value={used / u.rpm} tone="bg-gold-text" />
            {byWho && (byWho.cavalry > 0 || byWho.infantry > 0) && (
              <p className="mt-1.5 text-[12px] text-muted">You {byWho.main} · Cavalry {byWho.cavalry} · Infantry {byWho.infantry}</p>
            )}
          </div>
        )}
      </Section>
    </>
  );
}

const Stat = ({ label, value, note }: { label: string; value: string; note?: string }) => (
  <div><dt className="text-muted">{label}</dt><dd className="font-medium">{value}{note && <span className="font-normal text-muted"> ({note})</span>}</dd></div>
);

function ChangesTab({ changes, running, onRevertAll }: { changes: ChangedFile[]; running: boolean; onRevertAll: () => void }) {
  const [open, setOpen] = useState<string | null>(changes[0]?.path ?? null);
  if (!changes.length) return <p className="px-5 py-6 text-[14px] text-muted">No files changed in this session yet. Edits show here as they happen.</p>;
  const added = changes.reduce((n, f) => n + f.added, 0), removed = changes.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="p-3">
      <div className="mb-3 flex items-center justify-between px-2 text-[13px]">
        <span>{changes.length} file{changes.length === 1 ? '' : 's'} changed · <span className="text-success">+{added}</span> <span className="text-danger">−{removed}</span></span>
        <button type="button" disabled={running} onClick={onRevertAll} className="inline-flex items-center gap-1.5 font-medium text-danger disabled:opacity-40" title="Put every file back as it was before this session changed it">
          <RotateCcw size={13} />Revert all
        </button>
      </div>
      <ul className="space-y-2">
        {changes.map((f) => {
          const isOpen = open === f.path;
          return (
            <li key={f.path} className="overflow-hidden rounded-card border border-border bg-surface">
              <button type="button" onClick={() => setOpen(isOpen ? null : f.path)} aria-expanded={isOpen}
                className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-sidebar">
                {isOpen ? <ChevronDown size={14} className="text-faint" /> : <ChevronRight size={14} className="text-faint" />}
                <FileText size={14} className="text-muted" />
                <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{f.path}</span>
                {f.created && <span className="text-[11px] text-muted">new</span>}
                <span className="shrink-0 font-mono text-[12px]"><span className="text-success">+{f.added}</span> <span className="text-danger">−{f.removed}</span></span>
              </button>
              {isOpen && (
                <div className="max-h-[420px] overflow-y-auto border-t border-border py-1">
                  {f.movedFrom && <p className="px-4 py-1 font-mono text-[12px] text-muted">moved from {f.movedFrom}</p>}
                  {f.hunks.length ? <Diff hunks={f.hunks} maxRows={300} /> : <p className="px-4 py-2 text-[13px] text-muted">No line changes to show.</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="mt-3 px-2 text-[12px] text-faint">Edits are already saved to disk. Revert puts files back; to undo just part, use Rewind (Esc twice in an empty message box).</p>
    </div>
  );
}

function PlanTab({ items, todos }: { items: Item[]; todos: Todo[] }) {
  const plan = latestPlan(items);
  const [copied, setCopied] = useState(false);
  if (!plan && !todos.length) return <p className="px-5 py-6 text-[14px] text-muted">No plan yet. Switch to Plan mode (Shift+Tab) to have HieriesCode explore first and propose one.</p>;
  const done = todos.filter((t) => t.status === 'completed').length;
  return (
    <div className="p-5">
      {todos.length > 0 && (
        <div className="mb-5">
          <p className="mb-2 flex justify-between text-[13px] font-medium"><span>Steps</span><span className="text-muted">{done} / {todos.length}</span></p>
          <ul className="space-y-2">
            {todos.map((t, i) => (
              <li key={i} className={`flex items-start gap-2.5 rounded-card border border-border bg-surface px-3 py-2.5 text-[14px] ${t.status === 'in_progress' ? 'border-gold' : ''}`}>
                <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border ${t.status === 'completed' ? 'border-text bg-text text-surface' : 'border-faint'}`}>{t.status === 'completed' && <Check size={12} />}</span>
                <span className={t.status === 'completed' ? 'text-faint line-through' : ''}>{i + 1}. {t.content}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan && (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[13px] font-medium">Latest plan</p>
            {plan.file && (
              <button type="button" onClick={async () => { if (await platform.copy(plan.file!)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}
                className="inline-flex items-center gap-1 text-[12px] text-gold-text">{copied ? <Check size={12} /> : <Copy size={12} />}Copy plan file path</button>
            )}
          </div>
          <div className="rounded-card border border-border bg-surface px-4 py-3 text-[14px]"><Markdown text={plan.markdown} /></div>
        </div>
      )}
    </div>
  );
}

function FilesTab({ items }: { items: Item[] }) {
  const files = filesRead(items);
  if (!files.length) return <p className="px-5 py-6 text-[14px] text-muted">Files HieriesCode reads show here.</p>;
  return (
    <div className="p-3">
      <p className="mb-2 px-2 text-[13px] text-muted">Read this session</p>
      <ul>
        {files.map((f) => (
          <li key={f.path} className="flex items-center gap-2.5 rounded-control px-2 py-1.5 font-mono text-[13px] hover:bg-sidebar">
            {f.dir ? <Folder size={14} className="text-muted" /> : <FileText size={14} className="text-muted" />}
            <span className="min-w-0 flex-1 truncate">{f.path}</span>
            {f.reads > 1 && <span className="text-[11px] text-faint">{f.reads}×</span>}
            <button type="button" aria-label={`Copy ${f.path}`} onClick={() => void platform.copy(f.path)} className="rounded-[4px] p-0.5 text-faint hover:text-text"><Copy size={12} /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}
