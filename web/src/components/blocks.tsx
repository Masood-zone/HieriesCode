// The pieces of a turn (screens 02, 03, 20b): user block, thinking, folded tool rows, diffs,
// commands, the tasks card, the turn footer and the compaction divider.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Brain, Check, Flag, ChevronDown, ChevronRight, CircleAlert, Copy, FileSearch, FilePen, FilePlus, FolderInput,
  Globe, Hourglass, MonitorSmartphone, Layers, Quote, RotateCcw, Sparkles, ListChecks, Loader2, Pencil, Puzzle, Search, SquareTerminal, Bot, Wrench, X, FlaskConical, Info, TriangleAlert, OctagonX,
} from 'lucide-react';
import type { Todo } from '../api';
import type { Item } from '../transcript';
import { commandsLabel, exploreLabel, type ToolItem } from '../group';
import { Diff } from './Diff';
import { Markdown } from './Markdown';
import { platform } from '../platform';

const secs = (ms: number) => Math.max(1, Math.round(ms / 1000));
export const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));
export function fmtDuration(ms: number) {
  if (ms < 1000) return '<1s';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

// ── User ────────────────────────────────────────────────────────────────────
/** The message with /skill names and @files shown as chips. */
function MessageText({ text }: { text: string }) {
  const parts = text.split(/((?:^|(?<=\s))[/@][\w./:#-]+)/g);
  return (
    <p className="whitespace-pre-wrap break-words">
      {parts.map((p, i) => /^\/[\w.:-]+$/.test(p)
        ? <span key={i} className="mx-0.5 inline-flex items-center gap-1 rounded-[6px] border border-gold/40 bg-gold-tint px-1.5 font-mono text-[13px] text-gold-text"><Sparkles size={12} />{p}</span>
        : /^@[\w./:#-]+$/.test(p)
          ? <span key={i} className="mx-0.5 rounded-[6px] border border-border bg-surface px-1.5 font-mono text-[13px]">{p}</span>
          : <span key={i}>{p}</span>)}
    </p>
  );
}

const FOLD_LINES = 12;

export function UserBlock({ item, onEdit }: { item: Extract<Item, { kind: 'user' }>; onEdit?: () => void }) {
  const [all, setAll] = useState(false);
  if (!item.text && !item.notes.length) return null;
  const lines = item.text.split('\n');
  const folded = !all && lines.length > FOLD_LINES;
  return (
    <div className="group/user relative rounded-card bg-sidebar px-5 py-4">
      {onEdit && (
        <button type="button" onClick={onEdit} aria-label="Edit this message" title="Edit this message (rewinds the conversation to here)"
          className="absolute top-2.5 right-2.5 hidden rounded-control p-1.5 text-muted hover:bg-surface hover:text-text group-focus-within/user:block group-hover/user:block">
          <Pencil size={14} />
        </button>
      )}
      <MessageText text={folded ? lines.slice(0, FOLD_LINES).join('\n') : item.text} />
      {lines.length > FOLD_LINES && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1.5 text-[13px] font-medium text-gold-text">
          {folded ? `Show all ${lines.length} lines` : 'Show less'}
        </button>
      )}
      {item.notes.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {item.notes.map((n) => <li key={n} className="rounded-control border border-border bg-surface px-2 py-0.5 font-mono text-[12px] text-muted">{n}</li>)}
        </ul>
      )}
    </div>
  );
}

// ── A row that folds open ───────────────────────────────────────────────────
function Row({ icon, children, right, open, onToggle, busy, error, label, actions }: {
  icon: ReactNode; children: ReactNode; right?: ReactNode; open?: boolean; onToggle?: () => void; busy?: boolean; error?: boolean; label?: string;
  /** Shown at the row's end while it is hovered or focused (screen 25). */
  actions?: ReactNode;
}) {
  const body = (
    <>
      <span className={`flex w-5 shrink-0 justify-center ${error ? 'text-danger' : 'text-muted'}`}>{busy ? <Loader2 size={16} className="animate-spin text-gold" /> : icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {right && <span className="shrink-0 text-[13px]">{right}</span>}
      {onToggle && (open ? <ChevronDown size={16} className="shrink-0 text-faint" /> : <ChevronRight size={16} className="shrink-0 text-faint" />)}
    </>
  );
  const cls = 'flex w-full items-center gap-3 rounded-control px-3 py-2 text-left text-[14px] text-muted';
  if (!onToggle) return <div className={cls}>{body}</div>;
  return (
    <div className="group/row flex items-center rounded-control hover:bg-sidebar">
      <button type="button" onClick={onToggle} aria-expanded={open} aria-label={label} className="flex min-w-0 flex-1 items-center gap-3 rounded-control px-3 py-2 text-left text-[14px] text-muted">{body}</button>
      {actions && <span className="mr-1.5 hidden shrink-0 group-focus-within/row:block group-hover/row:block">{actions}</span>}
    </div>
  );
}

/** "Copy path" for a tool row that touched a file (screen 25). */
function CopyPathAction({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" title="Copy path" aria-label={`Copy path ${path}`}
      onClick={async () => { if (await platform.copy(path)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}
      className="inline-flex items-center gap-1 rounded-control border border-border bg-surface px-2 py-1 text-[12px] text-muted hover:text-text">
      {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? 'Copied' : 'Copy path'}
    </button>
  );
}

const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono text-[13px] text-text">{children}</span>;
const Verb = ({ children }: { children: ReactNode }) => <span className="mr-2 font-medium text-text">{children}</span>;

/** "Loaded skill frontend-design" when the message started with /skill-name (19). */
export function SkillLoadedRow({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-3 px-3 py-1.5 text-[14px] text-muted">
      <Sparkles size={16} className="text-gold-text" />Loaded skill
      <span className="rounded-[6px] border border-border bg-surface px-2 py-0.5 font-mono text-[13px] text-text">{name}</span>
    </div>
  );
}

// ── Thinking ────────────────────────────────────────────────────────────────
export function ThinkingRow({ item }: { item: Extract<Item, { kind: 'thinking' }> }) {
  const [open, setOpen] = useState(false);
  const live = item.endAt === null;
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex items-center gap-1.5 rounded-control px-1 py-1 text-[14px] text-faint hover:text-muted">
        <Brain size={14} />
        {live ? 'Thinking…' : `Thought for ${secs((item.endAt ?? item.startAt) - item.startAt)}s`}
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && <p className="mt-1 ml-1 whitespace-pre-wrap border-l-2 border-border pl-4 text-[14px] text-muted">{item.text}</p>}
    </div>
  );
}

// ── Explore group ───────────────────────────────────────────────────────────
export function ExploreRow({ tools }: { tools: ToolItem[] }) {
  const [open, setOpen] = useState(false);
  const busy = tools.some((t) => t.endAt === null);
  return (
    <div>
      <Row icon={<FileSearch size={16} />} busy={busy} open={open} onToggle={() => setOpen(!open)}>{exploreLabel(tools)}</Row>
      {open && (
        <ul className="mt-1 ml-11 space-y-1 border-l border-border pl-4 text-[13px]">
          {tools.map((t) => (
            <li key={t.key} className="flex gap-2">
              <span className="text-muted">{t.name === 'read_file' ? 'Read' : t.name === 'list_dir' ? 'Listed' : 'Searched'}</span>
              <span className="truncate font-mono text-text">{t.name === 'search' ? `/${String(t.input.pattern ?? '')}/ ${String(t.input.path ?? '')}` : String(t.input.path ?? '.')}</span>
              {t.summary && <span className={t.isError ? 'text-danger' : 'text-faint'}>· {t.summary}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Terminal commands group ─────────────────────────────────────────────────
/** Every terminal command of a run folds into one "Ran a command" row; open it to see each one. */
export function CommandsRow({ tools, awaitingKey }: { tools: ToolItem[]; awaitingKey?: string }) {
  const [open, setOpen] = useState(false);
  const busy = tools.some((t) => t.endAt === null);
  const failed = tools.filter((t) => t.endAt !== null && t.isError).length;
  // A command waiting on a permission card stays in view, so the question is never hidden.
  const shown = open || (!!awaitingKey && tools.some((t) => t.key === awaitingKey));
  return (
    <div>
      <Row icon={<SquareTerminal size={16} />} busy={busy} open={shown} onToggle={() => setOpen(!shown)}
        right={!busy && failed ? <span className="inline-flex items-center gap-1 text-danger"><X size={14} />{failed} failed</span> : undefined}>
        <Verb>{commandsLabel(tools)}</Verb>
      </Row>
      {shown && (
        <div className="mt-1 ml-5 space-y-1 border-l border-border pl-3">
          {tools.map((t) => <ToolRow key={t.key} tool={t} awaiting={t.key === awaitingKey} />)}
        </div>
      )}
    </div>
  );
}

// ── Tool rows ───────────────────────────────────────────────────────────────
export function ToolRow({ tool, awaiting = false }: { tool: ToolItem; awaiting?: boolean }) {
  const d = tool.display;
  const busy = tool.endAt === null;
  if (awaiting && busy) return <AwaitingRow tool={tool} />;
  const input = tool.input;
  const path = String(input.path ?? '');

  if (tool.name === 'todo_write') return null; // shown as the tasks card instead
  if (tool.name === 'exit_plan_mode' && !tool.isError) return null; // shown as the plan card

  if (tool.name === 'edit_file') {
    return (
      <FoldWithPanel tool={tool} busy={busy} icon={<FilePen size={16} />} defaultOpen
        title={<><Verb>{busy ? 'Editing' : tool.isError ? 'Could not edit' : 'Edited'}</Verb><Mono>{d?.kind === 'edit' ? d.path : path}</Mono></>}
        right={d?.kind === 'edit' ? <span className="font-mono"><span className="text-success">+{d.added}</span> <span className="text-danger">−{d.removed}</span></span> : undefined}
        panel={d?.kind === 'edit' ? <FilePanel path={d.path}><Diff hunks={d.hunks} /></FilePanel> : undefined} />
    );
  }

  if (tool.name === 'write_file' || tool.name === 'append_file') {
    const verb = busy ? 'Writing' : tool.isError ? 'Could not write' : d?.kind === 'write' ? (d.created ? 'Created' : 'Rewrote') : 'Appended to';
    const lines = d?.kind === 'write' || d?.kind === 'append' ? d.preview : null;
    const start = d?.kind === 'append' ? d.startLine : 1;
    return (
      <FoldWithPanel tool={tool} busy={busy} icon={<FilePlus size={16} />}
        title={<><Verb>{verb}</Verb><Mono>{d && 'path' in d ? d.path : path}</Mono></>}
        right={d && 'lines' in d ? <span className="font-mono text-success">+{lineCount(d.lines, d.preview)}</span> : undefined}
        panel={lines ? <FilePanel path={d && 'path' in d ? d.path : path}><Diff hunks={[{ startLine: start, old: '', new: lines.join('\n') }]} maxRows={60} /></FilePanel> : undefined} />
    );
  }

  if (tool.name === 'move_file') {
    return <Row icon={<FolderInput size={16} />} busy={busy} error={tool.isError}>
      <Verb>{busy ? 'Moving' : 'Moved'}</Verb><Mono>{String(input.from ?? '')}</Mono> → <Mono>{String(input.to ?? '')}</Mono>
      {!busy && tool.isError && <span className="text-danger"> · {tool.summary}</span>}
    </Row>;
  }

  if (tool.name === 'run_command') return <CommandRow tool={tool} />;

  if (tool.name === 'render_page' && d?.kind === 'screenshot') {
    return (
      <FoldWithPanel tool={tool} busy={busy} icon={<MonitorSmartphone size={16} />} defaultOpen
        title={<><Verb>Rendered</Verb><Mono>{d.target}</Mono></>}
        right={tool.summary ? <span className="font-mono text-faint">{firstLine(tool.summary.replace(/^Rendered at [^·]+· /, ''))}</span> : undefined}
        panel={<Screenshots shots={d.shots} findings={tool.content ?? ''} />} />
    );
  }

  const generic: Record<string, [ReactNode, string, string, string]> = {
    web_fetch: [<Globe size={16} />, 'Fetching', 'Fetched', String(input.url ?? '')],
    render_page: [<MonitorSmartphone size={16} />, 'Rendering', 'Render', String(input.target ?? '')],
    web_search: [<Search size={16} />, 'Searching the web for', 'Searched the web for', `"${String(input.query ?? '')}"`],
    use_skill: [<Puzzle size={16} />, 'Loading skill', 'Loaded skill', String(input.name ?? '')],
    task: [<Bot size={16} />, 'Sub-agent working on', 'Sub-agent', String(input.description ?? '')],
    exit_plan_mode: [<ListChecks size={16} />, 'Presenting plan', 'Plan', ''],
  };
  const [icon, during, after, subject] = generic[tool.name] ?? [<Wrench size={16} />, tool.name, tool.name, path];
  return (
    <FoldWithPanel tool={tool} busy={busy} icon={icon}
      title={<><Verb>{busy ? during : after}</Verb>{subject && <Mono>{subject}</Mono>}</>}
      right={!busy && tool.summary ? <span className={`font-mono ${tool.isError ? 'text-danger' : 'text-faint'}`}>{firstLine(tool.summary)}</span> : undefined}
      panel={tool.content ? <OutputPanel text={tool.content} /> : undefined} />
  );
}

/** The row of a tool whose permission card is open: it hasn't started. */
function AwaitingRow({ tool }: { tool: ToolItem }) {
  const verbs: Record<string, string> = {
    run_command: 'run a command', edit_file: 'edit a file', write_file: 'write a file', append_file: 'add to a file', move_file: 'move a file',
    read_file: 'read a file', list_dir: 'list a folder', search: 'search files', web_fetch: 'fetch a page', web_search: 'search the web',
  };
  return <Row icon={<Hourglass size={16} className="text-gold-text" />}><span className="text-muted">Waiting for your approval to {verbs[tool.name] ?? `use ${tool.name}`}…</span></Row>;
}

/** Lines in a written file: a final newline doesn't start another line. */
const lineCount = (n: number, preview: string[]) => (preview.length && preview[preview.length - 1] === '' && preview.length === n ? n - 1 : n);

const firstLine = (s: string) => { const l = s.split('\n')[0]; return l.length > 60 ? l.slice(0, 59) + '…' : l; };

function FoldWithPanel({ tool, busy, icon, title, right, panel, defaultOpen = false, tinted = false }: {
  tool: ToolItem; busy: boolean; icon: ReactNode; title: ReactNode; right?: ReactNode; panel?: ReactNode; defaultOpen?: boolean; tinted?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const failed = !busy && tool.isError;
  // The file this tool touched, for the hover "Copy path" action (screen 25).
  const d = tool.display;
  const filePath = d && 'path' in d ? d.path : typeof tool.input.path === 'string' ? tool.input.path : '';
  return (
    <div className={tinted ? 'overflow-hidden rounded-card border border-danger/25 bg-danger-tint/60 [&_pre]:rounded-none [&_pre]:border-0 [&_pre]:border-t [&_pre]:border-danger/20' : ''}>
      <Row icon={failed ? <CircleAlert size={16} /> : icon} busy={busy} error={failed} right={right} open={open} onToggle={panel || failed ? () => setOpen(!open) : undefined}
        actions={filePath && !busy ? <CopyPathAction path={filePath} /> : undefined}>{title}</Row>
      {failed && open && !panel && <p className="mt-1 ml-11 text-[13px] text-danger">{tool.summary}</p>}
      {open && panel && <div className={tinted ? '' : 'mt-2'}>{failed && !tinted && <p className="mb-2 ml-11 text-[13px] text-danger">{tool.summary}</p>}{panel}</div>}
    </div>
  );
}

function FilePanel({ path, children }: { path: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-card border border-border bg-surface">
      <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <span className="truncate font-mono text-[13px] text-muted">{path}</span>
        <button type="button" aria-label="Copy path" onClick={async () => { if (await platform.copy(path)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}
          className="rounded-control p-1 text-muted hover:bg-sidebar hover:text-text">{copied ? <Check size={14} /> : <Copy size={14} />}</button>
      </div>
      <div className="max-h-[480px] overflow-y-auto py-1">{children}</div>
    </div>
  );
}

/** render_page's screenshots side by side (narrowest first), each opening full size, and the findings. */
function Screenshots({ shots, findings }: { shots: { width: number; path: string }[]; findings: string }) {
  const src = (p: string) => `/api/screenshots/${encodeURIComponent(p.split(/[\\/]/).pop() ?? '')}`;
  return (
    <div className="ml-11 space-y-2">
      <ul className="flex flex-wrap items-end gap-3" aria-label="Screenshots">
        {shots.map((s) => (
          <li key={s.path}>
            <a href={src(s.path)} target="_blank" rel="noreferrer" className="block rounded-control border border-border bg-surface p-1 hover:border-gold focus-visible:outline-2 focus-visible:outline-gold">
              <img src={src(s.path)} alt={`Screenshot at ${s.width}px wide`} loading="lazy" className="h-40 w-auto max-w-[220px] object-cover object-top" />
            </a>
            <span className="mt-1 block text-center font-mono text-[12px] text-muted">{s.width}px</span>
          </li>
        ))}
      </ul>
      {findings && <OutputPanel text={findings} />}
    </div>
  );
}

function OutputPanel({ text }: { text: string }) {
  return <pre className="max-h-80 overflow-auto rounded-card border border-border bg-code px-4 py-3 font-mono text-[12.5px] leading-[1.6] whitespace-pre-wrap break-words">{text}</pre>;
}

/** "Ran npm test -- auth   ✓ passed" / "✗ exit code 1", and the check after edits (20d). */
function CommandRow({ tool }: { tool: ToolItem }) {
  const busy = tool.endAt === null;
  const d = tool.display;
  const command = d?.kind === 'command' || d?.kind === 'check' ? d.command : String(tool.input.command ?? '');
  const isCheck = d?.kind === 'check' || tool.id.startsWith('verify_');
  const output = (tool.content ?? '').replace(/^exit code: -?\d+\n/, '');
  const exit = d && 'exitCode' in d ? d.exitCode : null;
  const denied = tool.summary === 'Denied by user' || /^Not allowed/.test(tool.summary ?? '');
  const right = busy ? undefined
    : denied ? <span className="text-danger">{tool.summary}</span>
    : tool.isError
      ? <span className="inline-flex items-center gap-1 text-danger"><X size={14} />{exit !== null && exit !== undefined ? `exit code ${exit}` : 'failed'}{d?.kind === 'check' ? ` · sent back to fix (attempt ${d.attempt} of ${d.maxAttempts})` : ''}</span>
      : <span className="inline-flex items-center gap-1 text-success"><Check size={14} />{isCheck ? 'passed' : 'done'}</span>;
  const failedRun = !busy && tool.isError && !denied && !!output.trim();
  return (
    <FoldWithPanel tool={tool} busy={busy} icon={isCheck ? <FlaskConical size={16} /> : <SquareTerminal size={16} />} defaultOpen={failedRun} tinted={failedRun}
      title={<><Verb>{isCheck ? (busy ? 'Checking' : 'Checked') : busy ? 'Running' : denied ? "Didn't run" : 'Ran'}</Verb><Mono>{command.split('\n')[0]}</Mono></>}
      right={right}
      panel={!busy && output.trim() && !denied ? <OutputPanel text={output} /> : undefined} />
  );
}

// ── Tasks card (03) ─────────────────────────────────────────────────────────
export function TasksCard({ todos, live }: { todos: Todo[]; live: boolean }) {
  const done = todos.filter((t) => t.status === 'completed').length;
  return (
    <section aria-label="Tasks" className="w-full max-w-sm rounded-card border border-border bg-surface px-4 py-3">
      <header className="mb-2 flex items-center justify-between">
        <h2 className="font-display text-[15px] font-semibold">Tasks</h2>
        <span className="text-[12px] text-muted">{done} of {todos.length}</span>
      </header>
      <ul className="space-y-1.5 text-[14px]">
        {todos.map((t, i) => (
          <li key={i} className="flex items-start gap-2.5">
            <span className="mt-[3px] shrink-0">
              {t.status === 'completed' ? <Check size={15} className="text-faint" />
                : t.status === 'in_progress' ? (live ? <Loader2 size={15} className="animate-spin text-gold" /> : <span className="block h-[15px] w-[15px] rounded-full border-2 border-gold" />)
                : <span className="block h-[15px] w-[15px] rounded-[4px] border border-faint" />}
            </span>
            <span className={t.status === 'completed' ? 'text-faint line-through' : t.status === 'in_progress' ? 'font-medium' : ''}>{t.content}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Answer, footer, divider, notices ───────────────────────────────────────
export function AnswerBlock({ item, onQuote, onReport }: { item: Extract<Item, { kind: 'assistant' }>; onQuote?: (text: string) => void; /** Report something the AI wrote (desktop). */ onReport?: (text: string) => void }) {
  // Screen 25: selecting prose in an answer raises a small toolbar — Copy, or Quote into the composer.
  const wrap = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<{ text: string; x: number; y: number } | null>(null);
  const [copied, setCopied] = useState(false);

  const onMouseUp = () => {
    const s = window.getSelection();
    const t = s?.toString().trim() ?? '';
    if (!t || !s?.rangeCount || !wrap.current || !wrap.current.contains(s.anchorNode)) { setSel(null); return; }
    const r = s.getRangeAt(0).getBoundingClientRect();
    const host = wrap.current.getBoundingClientRect();
    setSel({ text: t, x: r.left - host.left + r.width / 2, y: Math.max(r.top - host.top, 0) });
  };
  useEffect(() => {
    if (!sel) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setSel(null); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [sel]);

  return (
    <div ref={wrap} className="relative text-[15px] leading-[1.7]" onMouseUp={onMouseUp}>
      {sel && (
        <div role="toolbar" aria-label="Selection actions" style={{ left: sel.x, top: sel.y - 8 }}
          className="absolute z-20 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-control border border-border bg-surface p-1 shadow-composer">
          <button type="button" onClick={async () => { if (await platform.copy(sel.text)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}
            className="inline-flex items-center gap-1.5 rounded-control px-2.5 py-1 text-[13px] hover:bg-sidebar">
            {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy'}
          </button>
          {onQuote && (
            <>
              <span className="h-4 w-px bg-border" aria-hidden />
              <button type="button" onClick={() => { onQuote(sel.text); setSel(null); window.getSelection()?.removeAllRanges(); }}
                className="inline-flex items-center gap-1.5 rounded-control px-2.5 py-1 text-[13px] hover:bg-sidebar">
                <Quote size={14} />Quote
              </button>
            </>
          )}
        </div>
      )}
      <Markdown text={item.text} />
      {item.streaming && <span className="ml-0.5 inline-block h-4 w-[3px] translate-y-0.5 animate-pulse rounded-full bg-gold" aria-hidden />}
      {onReport && !item.streaming && (
        <button type="button" onClick={() => onReport(item.text)} title="Report this reply" className="mt-1 inline-flex items-center gap-1.5 rounded-control py-0.5 pr-2 text-[12px] leading-normal text-faint hover:text-text"><Flag size={12} />Report</button>
      )}
    </div>
  );
}

export function TurnFooter({ item }: { item: Extract<Item, { kind: 'footer' }> }) {
  const s = item.stats;
  const parts = [
    s.ms ? fmtDuration(s.ms) : null,
    s.inTokens ? `${fmtTokens(s.inTokens)} in` : null,
    s.outTokens ? `${fmtTokens(s.outTokens)} out` : null,
    s.requests ? `${s.requests} request${s.requests === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  if (!parts.length && !s.interrupted) return null; // e.g. a turn redrawn from a saved session
  return (
    <p className="font-mono text-[12px] text-faint">
      {s.interrupted && <span className="mr-2 inline-flex items-center gap-1 font-sans text-[13px] text-muted"><OctagonX size={13} />Stopped by you{parts.length ? ' ·' : ''}</span>}
      {parts.join(' · ')}
    </p>
  );
}

export function CompactedDivider({ item }: { item: Extract<Item, { kind: 'compacted' }> }) {
  return (
    <div className="my-2 flex items-center gap-4" role="separator">
      <span className="h-px flex-1 bg-border" />
      <span className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-4 py-1.5 text-[13px] text-muted">
        <Layers size={14} />
        Earlier messages were summarised to free up context · {fmtTokens(item.before)} → {fmtTokens(item.after)} tokens
      </span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** Files put back by a rewind (20c). Redo is out of scope. */
export function RewoundRow({ item }: { item: Extract<Item, { kind: 'rewound' }> }) {
  const n = item.files.length;
  return (
    <div className="flex items-center gap-3 rounded-card border border-border bg-sidebar px-4 py-2.5 text-[14px] text-muted">
      <RotateCcw size={15} />
      <span>{item.turns > 1 ? `Rewound ${n} file${n === 1 ? '' : 's'} to before “${item.label}”` : `Undid ${n} file${n === 1 ? '' : 's'} from “${item.label}”`}</span>
      {item.skipped.length > 0 && <span className="text-gold-text">· {item.skipped.length} skipped</span>}
    </div>
  );
}

export function NoticeRow({ item }: { item: Extract<Item, { kind: 'notice' }> }) {
  const tone = item.level === 'error' ? 'text-danger' : item.level === 'warn' ? 'text-gold-text' : 'text-faint';
  const Icon = item.level === 'error' ? CircleAlert : item.level === 'warn' ? TriangleAlert : Info;
  return <p className={`flex items-start gap-2 px-3 text-[13px] ${tone}`}><Icon size={14} className="mt-[3px] shrink-0" /><span>{item.text}</span></p>;
}
