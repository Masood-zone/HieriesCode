// The sidebar (01, 02, 12): New session, the project picker, the project's sessions under
// Today / Yesterday / Earlier. No account avatar.
import { useEffect, useRef, useState } from 'react';
import { Archive, Check, ChevronDown, ChevronRight, ChevronsUpDown, FolderOpen, FolderPlus, History, MessageSquare, Monitor, Moon, MoreHorizontal, Pencil, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings as SettingsIcon, Sun, Trash2, X } from 'lucide-react';
import { api, type Project, type SavedSession } from '../api';
import { platform } from '../platform';
import { getTheme, onThemeChange, setTheme, type Theme } from '../theme';
import { DRAFTS_EVENT, draftSessions, type Draft } from '../drafts';
import { LogoMark, Wordmark } from './Logo';

/** "now", "5m", "2h", "1d", "4d", "3w". */
export function shortAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 86_400 * 14) return `${Math.floor(s / 86_400)}d`;
  return `${Math.floor(s / (86_400 * 7))}w`;
}

/** Sessions split by local calendar day: Today, Yesterday, Earlier. */
export function groupByDay<T extends { updated: string }>(list: T[], now = new Date()): { label: 'Today' | 'Yesterday' | 'Earlier'; items: T[] }[] {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups = { Today: [] as T[], Yesterday: [] as T[], Earlier: [] as T[] };
  for (const s of list) {
    const t = new Date(s.updated).getTime();
    (t >= start ? groups.Today : t >= start - 86_400_000 ? groups.Yesterday : groups.Earlier).push(s);
  }
  return (['Today', 'Yesterday', 'Earlier'] as const).filter((k) => groups[k].length).map((label) => ({ label, items: groups[label] }));
}

const GROUP_ICON = { Today: MessageSquare, Yesterday: History, Earlier: Archive };

/** Which sidebar sections (24) are collapsed, kept in this browser only. */
const WIDTH_KEY = 'hieries.sidebar.width';
export const SIDEBAR_MIN = 200, SIDEBAR_MAX = 480, SIDEBAR_DEFAULT = 264;
export const clampWidth = (w: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)));
function loadWidth(): number {
  try { const n = Number(localStorage.getItem(WIDTH_KEY)); return n ? clampWidth(n) : SIDEBAR_DEFAULT; } catch { return SIDEBAR_DEFAULT; }
}
const SECTIONS_KEY = 'hieries.sidebar.sections';
function loadCollapsed(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') as Record<string, boolean>; } catch { return {}; }
}

/** Sessions whose title holds every word of the query, in any order and case. */
export function filterSessions<T extends { title: string | null }>(list: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((s) => { const t = (s.title ?? '').toLowerCase(); return words.every((w) => t.includes(w)); });
}

export function Sidebar({ cwd, folderName, currentId, refreshKey, settingsOpen, overlay = false, searchKey = 0, onNew, onOpen, onProject, onSettings, onClose, onCollapse, onDeleted }: {
  cwd: string | null; folderName: string | null; currentId: string | null; refreshKey: number; settingsOpen: boolean;
  /** Shown over the page from the narrow window's rail (11). */
  overlay?: boolean;
  /** Bumped by Ctrl/Cmd+K: focus the search box. */
  searchKey?: number;
  onNew: () => void; onOpen: (id: string) => void; onProject: (cwd: string) => void; onSettings: () => void; onClose?: () => void;
  /** Wide layout: hide the sidebar down to the icon rail (the button next to the logo). */
  onCollapse?: () => void;
  /** A session was deleted (the page leaves it if it was open). */
  onDeleted?: (id: string) => void;
}) {
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => draftSessions());
  const search = useRef<HTMLInputElement>(null);
  // Width: drag the handle on the right edge (or focus it and use the arrow keys); double-click resets.
  const [width, setWidthState] = useState(loadWidth);
  const setWidth = (w: number) => { const v = clampWidth(w); setWidthState(v); try { localStorage.setItem(WIDTH_KEY, String(v)); } catch { /* private mode */ } };
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = width;
    const move = (ev: PointerEvent) => setWidth(w0 + ev.clientX - x0);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.cursor = ''; document.body.style.userSelect = ''; };
    document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  useEffect(() => {
    if (!cwd) return;
    let live = true;
    api.listSessions(cwd).then((r) => { if (live) setSessions(r.saved); }).catch(() => {});
    return () => { live = false; };
  }, [cwd, refreshKey]);
  useEffect(() => { if (searchKey) search.current?.focus(); }, [searchKey]);
  // Draft dots (27): follow the composer's saves, and re-read when the session list refreshes.
  useEffect(() => {
    const update = () => setDrafts(draftSessions());
    window.addEventListener(DRAFTS_EVENT, update);
    return () => window.removeEventListener(DRAFTS_EVENT, update);
  }, []);
  useEffect(() => { setDrafts(draftSessions()); }, [refreshKey]);
  const toggleSection = (label: string) => setCollapsed((c) => {
    const next = { ...c, [label]: !c[label] };
    try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  });

  const rename = async (id: string, title: string) => {
    setError(null);
    try {
      const r = await api.renameSession(id, title, cwd);
      setSessions((list) => list.map((x) => (x.id === id ? { ...x, title: r.title } : x)));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const remove = async (id: string) => {
    setError(null);
    try {
      await api.deleteSession(id, cwd);
      setSessions((list) => list.filter((x) => x.id !== id));
      onDeleted?.(id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const shown = filterSessions(sessions, query);

  return (
    <aside style={{ width: overlay ? SIDEBAR_DEFAULT : width }} className={`relative flex shrink-0 flex-col border-r border-border bg-sidebar px-4 py-5 ${overlay ? 'absolute inset-y-0 left-0 z-50 shadow-composer' : ''}`} aria-label="Sessions"
      onKeyDown={(e) => { if (overlay && e.key === 'Escape') { e.preventDefault(); onClose?.(); } }}>
      {onCollapse && !overlay && (
        <div role="separator" aria-orientation="vertical" aria-label="Sidebar width" aria-valuemin={SIDEBAR_MIN} aria-valuemax={SIDEBAR_MAX} aria-valuenow={width} tabIndex={0}
          title="Drag to resize, double-click to reset"
          onPointerDown={startDrag} onDoubleClick={() => setWidth(SIDEBAR_DEFAULT)}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 40 : 10;
            if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(width - step); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(width + step); }
            else if (e.key === 'Home') { e.preventDefault(); setWidth(SIDEBAR_MIN); }
            else if (e.key === 'End') { e.preventDefault(); setWidth(SIDEBAR_MAX); }
          }}
          className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:bg-gold after:opacity-0 hover:after:opacity-60 focus-visible:after:opacity-100 focus-visible:outline-none" />
      )}
      <div className="flex items-center px-2">
        <Wordmark size={32} />
        {onCollapse && (
          <button type="button" onClick={onCollapse} aria-label="Hide sidebar" title={`Hide sidebar (${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'}B)`}
            className="ml-auto rounded-control p-1.5 text-muted hover:bg-surface hover:text-text"><PanelLeftClose size={17} /></button>
        )}
      </div>
      <button type="button" onClick={onNew}
        className="mt-6 flex items-center justify-center gap-2 rounded-card bg-primary px-4 py-2.5 text-[15px] font-medium text-on-primary hover:opacity-95">
        <Plus size={16} />New session
      </button>
      <ProjectPicker cwd={cwd} name={folderName} onProject={onProject} />
      {sessions.length > 0 && (
        <div className="relative mt-3">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <label htmlFor="session-search" className="sr-only">Search sessions</label>
          <input id="session-search" ref={search} type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); } }}
            placeholder="Search sessions" autoComplete="off"
            className="w-full rounded-control border border-border bg-surface py-1.5 pr-2.5 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-gold" />
        </div>
      )}
      {error && <p role="alert" className="mt-2 px-2 text-[12px] text-danger">{error}</p>}
      <nav className="mt-4 min-h-0 flex-1 overflow-y-auto" aria-label="Saved sessions">
        {groupByDay(shown).map((g) => {
          const Icon = GROUP_ICON[g.label];
          const open = !collapsed[g.label];
          return (
            <section key={g.label} className="mb-3">
              {/* Sections (24) fold away: a chevron, the name, and how many sessions are inside. */}
              <button type="button" onClick={() => toggleSection(g.label)} aria-expanded={open}
                className="flex w-full items-center justify-between rounded-control px-2 py-1 text-[12px] font-medium text-muted hover:text-text">
                <span className="inline-flex items-center gap-1.5">
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <Icon size={13} />{g.label}
                </span>
                <span className="rounded-full bg-sidebar px-1.5 py-0.5 text-[11px] text-faint">{g.items.length}</span>
              </button>
              {open && (
                <ul>
                  {g.items.map((s) => (
                    <SessionRow key={s.id} s={s} current={s.id === currentId} draft={drafts[s.id]} onOpen={() => onOpen(s.id)}
                      onRename={(t) => rename(s.id, t)} onDelete={() => remove(s.id)} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
        {!sessions.length && <p className="px-2 text-[13px] text-faint">No saved sessions in this folder yet.</p>}
        {sessions.length > 0 && !shown.length && <p className="px-2 text-[13px] text-faint">No session titles match “{query.trim()}”.</p>}
      </nav>
      <div className="mt-2 flex items-center gap-1 border-t border-border pt-2">
        <button type="button" onClick={onSettings} aria-current={settingsOpen ? 'page' : undefined}
          className={`flex flex-1 items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-[14px] ${settingsOpen ? 'font-medium text-text' : 'text-muted hover:text-text'}`}>
          <SettingsIcon size={16} />Settings
        </button>
        <ThemeButton />
      </div>
    </aside>
  );
}

/** Cycles the theme: system → light → dark. The choice lives in this browser (theme.ts). */
function ThemeButton() {
  const [theme, setT] = useState<Theme>(getTheme);
  useEffect(() => onThemeChange(setT), []);
  const next: Theme = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
  const Icon = theme === 'system' ? Monitor : theme === 'light' ? Sun : Moon;
  return (
    <button type="button" onClick={() => setTheme(next)} title={`Theme: ${theme} — switch to ${next}`}
      aria-label={`Theme: ${theme}. Switch to ${next}`}
      className="shrink-0 rounded-control p-2 text-muted hover:text-text">
      <Icon size={16} />
    </button>
  );
}

/** One saved session: open it, or rename or delete it from its "…" menu. A saved draft (27)
 *  shows as a gold dot and an italic preview line under the title. */
function SessionRow({ s, current, draft, onOpen, onRename, onDelete }: {
  s: SavedSession; current: boolean; draft?: Draft; onOpen: () => void; onRename: (title: string) => Promise<void>; onDelete: () => Promise<void>;
}) {
  const [state, setState] = useState<'idle' | 'menu' | 'rename' | 'confirm'>('idle');
  const [name, setName] = useState(s.title ?? '');
  const wrap = useRef<HTMLLIElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const title = s.title || 'Untitled';
  useEffect(() => {
    if (state === 'idle') return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setState('idle'); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [state]);
  useEffect(() => { if (state === 'menu' || state === 'confirm') firstItem.current?.focus(); }, [state]);
  const close = () => { setState('idle'); more.current?.focus(); };
  const escape = (e: React.KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };

  if (state === 'rename') {
    const save = async () => { const t = name.replace(/\s+/g, ' ').trim(); if (t && t !== s.title) await onRename(t); close(); };
    return (
      <li ref={wrap} className="px-1 py-0.5">
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label htmlFor={`rename-${s.id}`} className="sr-only">New name for “{title}”</label>
          <input id={`rename-${s.id}`} autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={escape}
            onFocus={(e) => e.target.select()} onBlur={() => void save()}
            className="w-full rounded-control border border-gold bg-surface px-2 py-1.5 text-[14px] outline-none" />
        </form>
      </li>
    );
  }
  return (
    <li ref={wrap} className="group relative" onKeyDown={state === 'idle' ? undefined : escape}>
      <div className={`flex items-center rounded-control ${current ? 'bg-gold-tint' : 'hover:bg-surface'}`}>
        <button type="button" onClick={onOpen} aria-current={current ? 'page' : undefined}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-control px-2.5 py-2 text-left text-[14px] ${current ? 'font-medium text-text' : 'text-muted hover:text-text'}`}>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate">{title}</span>
              {draft && <span className="h-2 w-2 shrink-0 rounded-full bg-gold" title="Saved draft" />}
            </span>
            {draft && <span className="block truncate text-[12px] text-faint italic">Draft: {draft.text.replace(/\s+/g, ' ').trim()}</span>}
          </span>
          <span className={`shrink-0 text-[12px] text-faint ${state === 'idle' ? 'group-focus-within:hidden group-hover:hidden' : 'hidden'}`}>{shortAgo(s.updated)}</span>
        </button>
        <button ref={more} type="button" aria-label={`More for “${title}”`} aria-haspopup="menu" aria-expanded={state === 'menu'}
          onClick={() => setState(state === 'menu' ? 'idle' : 'menu')}
          className={`mr-1 shrink-0 rounded-control p-1 text-muted hover:text-text ${state === 'idle' ? 'hidden group-focus-within:block group-hover:block' : ''}`}>
          <MoreHorizontal size={15} />
        </button>
      </div>
      {state === 'menu' && (
        <div role="menu" aria-label={`“${title}”`} className="animate-pop absolute top-full right-0 z-30 mt-1 w-40 rounded-card border border-border bg-surface p-1 shadow-composer">
          <button ref={firstItem} type="button" role="menuitem" onClick={() => { setName(s.title ?? ''); setState('rename'); }}
            className="flex w-full items-center gap-2 rounded-control px-2.5 py-1.5 text-left text-[13px] hover:bg-gold-tint"><Pencil size={13} />Rename</button>
          <button type="button" role="menuitem" onClick={() => setState('confirm')}
            className="flex w-full items-center gap-2 rounded-control px-2.5 py-1.5 text-left text-[13px] text-danger hover:bg-gold-tint"><Trash2 size={13} />Delete</button>
        </div>
      )}
      {state === 'confirm' && (
        <div role="alertdialog" aria-label="Delete session" aria-describedby={`del-${s.id}`}
          className="absolute top-full right-0 left-0 z-30 mt-1 rounded-card border border-border bg-surface p-2.5 shadow-composer">
          <p id={`del-${s.id}`} className="text-[13px]">Delete “{title}”? Its conversation is removed; files it changed stay as they are.</p>
          <div className="mt-2 flex justify-end gap-1.5">
            <button ref={firstItem} type="button" onClick={close} className="rounded-control border border-border px-2.5 py-1 text-[13px] hover:border-gold"><X size={12} className="mr-1 inline" />Cancel</button>
            <button type="button" onClick={() => { void onDelete(); setState('idle'); }} className="rounded-control bg-danger px-2.5 py-1 text-[13px] font-medium text-white"><Trash2 size={12} className="mr-1 inline" />Delete</button>
          </div>
        </div>
      )}
    </li>
  );
}

function ProjectPicker({ cwd, name, onProject }: { cwd: string | null; name: string | null; onProject: (cwd: string) => void }) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    api.projects().then((r) => setProjects(r.projects)).catch(() => {});
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  return (
    <div ref={wrap} className="relative mt-3">
      <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)} title={cwd ?? undefined}
        className="flex w-full items-center gap-2.5 rounded-control border border-border bg-surface px-3 py-2 text-left font-mono text-[13px] hover:border-gold">
        <FolderOpen size={15} className="shrink-0 text-muted" /><span className="min-w-0 flex-1 truncate">{name ?? '…'}</span><ChevronsUpDown size={14} className="text-faint" />
      </button>
      {open && (
        <div className="animate-pop absolute inset-x-0 top-full z-30 mt-1 rounded-card border border-border bg-surface p-1.5 shadow-composer"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } }}>
          <ul role="listbox" aria-label="Projects">
            {projects.map((p) => (
              <li key={p.cwd}>
                <button type="button" role="option" aria-selected={p.cwd === cwd} onClick={() => { setOpen(false); if (p.cwd !== cwd) onProject(p.cwd); }}
                  className="flex w-full items-center gap-2 rounded-control px-2.5 py-2 text-left hover:bg-gold-tint">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px]">{p.name}</span>
                    <span className="block truncate font-mono text-[11.5px] text-faint">{p.cwdShort}</span>
                  </span>
                  {p.cwd === cwd && <Check size={14} className="text-gold-text" />}
                </button>
              </li>
            ))}
          </ul>
          <OpenFolder onOpen={(dir) => { setOpen(false); onProject(dir); }} />
        </div>
      )}
    </div>
  );
}

/** "Open another folder…": the desktop app's folder picker; the browser has none, so it takes a path. */
export function OpenFolder({ onOpen, compact = true }: { onOpen: (cwd: string) => void; compact?: boolean }) {
  const pick = platform.pickFolder;
  const [editing, setEditing] = useState(!compact && !pick);
  const [path, setPath] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const p = path.trim();
    if (!p) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.listSessions(p); // checks the folder exists
      onOpen(r.cwd);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  if (!editing) {
    return (
      <button type="button" onClick={() => { if (pick) void pick().then((dir) => { if (dir) onOpen(dir); }); else setEditing(true); }} className="mt-1 flex w-full items-center gap-2 border-t border-border px-2.5 pt-2.5 pb-1.5 text-[13px] font-medium text-gold-text">
        <FolderPlus size={14} />Open another folder…
      </button>
    );
  }
  return (
    <form className={`${compact ? 'mt-1 border-t border-border px-1 pt-2' : ''}`} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label htmlFor="open-folder" className="sr-only">Folder path</label>
      <div className="flex gap-1.5">
        <input id="open-folder" autoFocus value={path} onChange={(e) => setPath(e.target.value)} placeholder="~/projects/my-app"
          className="min-w-0 flex-1 rounded-control border border-border bg-bg px-2.5 py-1.5 font-mono text-[13px] outline-none focus:border-gold" />
        <button type="submit" disabled={busy || !path.trim()} className="rounded-control bg-primary px-3 text-[13px] font-medium text-on-primary disabled:opacity-40">Open</button>
      </div>
      {err && <p role="alert" className="mt-1.5 text-[12px] text-danger">{err}</p>}
    </form>
  );
}

/** The narrow window's icon rail (11): logo, New session, sessions, Settings. */
export function Rail({ onNew, onSessions, onSettings, settingsOpen, onExpand }: { onNew: () => void; onSessions: () => void; onSettings: () => void; settingsOpen: boolean; /** Wide layout with the sidebar hidden: bring it back. */ onExpand?: () => void }) {
  const btn = 'flex h-10 w-10 items-center justify-center rounded-control text-muted hover:bg-surface hover:text-text';
  return (
    <nav aria-label="App" className="flex w-14 shrink-0 flex-col items-center gap-2 border-r border-border bg-sidebar py-4">
      {platform.kind === 'web' && <LogoMark size={28} title="HieriesCode" />}
      {onExpand && <button type="button" onClick={onExpand} aria-label="Show sidebar" title={`Show sidebar (${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'}B)`} className={`${btn} mt-1`}><PanelLeftOpen size={18} /></button>}
      <button type="button" onClick={onNew} aria-label="New session" title="New session" className={`${btn} mt-3 bg-gold-tint text-text`}><Plus size={18} /></button>
      <button type="button" onClick={onSessions} aria-label="Sessions" title="Sessions" className={btn}><MessageSquare size={18} /></button>
      <span className="flex-1" />
      <button type="button" onClick={onSettings} aria-label="Settings" title="Settings" aria-current={settingsOpen ? 'page' : undefined} className={`${btn} ${settingsOpen ? 'text-text' : ''}`}><SettingsIcon size={18} /></button>
    </nav>
  );
}
