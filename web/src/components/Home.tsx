// Home / new session (01): the question, the composer in the middle, suggestions and recent projects.
import { useEffect, useState, type ReactNode } from 'react';
import { Folder } from 'lucide-react';
import { api, type Project } from '../api';
import { CHANGELOG, hasUnseenRelease } from '../changelog';
import { platform } from '../platform';
import { LogoMark } from './Logo';
import { OpenFolder } from './Sidebar';

export const SUGGESTIONS = ['Explain this codebase', 'Find and fix a bug', 'Write tests for '];

function ago(iso: string | null) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 3600) return 'Just now';
  if (s < 86_400) return 'Today';
  if (s < 172_800) return 'Yesterday';
  return `${Math.floor(s / 86_400)} days ago`;
}

export function Home({ folder, cwd, composer, onSuggest, onProject, onOpenChangelog, empty = null }: {
  folder: string; cwd: string | null; composer: ReactNode; onSuggest: (text: string) => void; onProject: (cwd: string) => void;
  /** Open the full changelog dialog. */
  onOpenChangelog?: () => void;
  /** Shown instead of the suggestions when the folder is empty (20f). */
  empty?: ReactNode;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [opening, setOpening] = useState(false);
  // The latest release the user hasn't seen yet (if the dialog already showed it after the reload,
  // closing the dialog marks it seen and this disappears).
  const unseenRelease = hasUnseenRelease() ? CHANGELOG[0] : null;
  useEffect(() => { api.projects().then((r) => setProjects(r.projects)).catch(() => {}); }, []);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[760px] flex-col items-center px-8 pt-[14vh] pb-12">
        <LogoMark size={52} />
        <h1 className="mt-5 text-center font-display text-[30px] font-semibold tracking-tight">What should we build in {folder}?</h1>
        <div className="mt-7 w-full">{composer}</div>
        {unseenRelease && (
          <section className="mt-4 w-full">
            <div className="mb-2 flex items-center justify-between px-1">
              <h2 className="text-[13px] font-medium text-muted">What’s new</h2>
              <button type="button" onClick={onOpenChangelog} className="text-[13px] font-medium text-gold-text">See all</button>
            </div>
            <div className="rounded-card border border-border bg-surface px-4 py-3">
              <h3 className="font-display text-[15px] font-semibold">v{unseenRelease.version}</h3>
              <p className="mt-0.5 text-[14px] text-muted">{unseenRelease.summary}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {unseenRelease.added.map((t) => (
                  <span key={t} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-success bg-success-tint text-[12px] text-success">
                    <span aria-hidden className="mt-[0.1em] h-1 w-1 shrink-0 rounded-full bg-success" />{t}
                  </span>
                ))}
              </div>
            </div>
          </section>
        )}
        {empty}
        {!empty && <div className="mt-4 flex flex-wrap justify-center gap-2">
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" onClick={() => onSuggest(s)}
              className="rounded-full border border-border bg-sidebar px-3.5 py-1.5 text-[13px] text-muted hover:border-gold hover:text-text">
              {s.trim()}{s.endsWith(' ') ? '…' : ''}
            </button>
          ))}
        </div>}
        {projects.length > 0 && (
          <section className="mt-12 w-full" aria-label="Recent projects">
            <div className="mb-2 flex items-center justify-between px-1">
              <h2 className="text-[13px] font-medium text-muted">Recent projects</h2>
              <button type="button" onClick={() => { if (platform.pickFolder) void platform.pickFolder().then((dir) => { if (dir) onProject(dir); }); else setOpening(!opening); }} className="text-[13px] font-medium text-gold-text">Open another folder…</button>
            </div>
            {opening && <div className="mb-2"><OpenFolder compact={false} onOpen={onProject} /></div>}
            <ul className="overflow-hidden rounded-card border border-border bg-surface">
              {projects.map((p) => (
                <li key={p.cwd} className="border-b border-border last:border-b-0">
                  <button type="button" onClick={() => p.cwd !== cwd && onProject(p.cwd)} aria-current={p.cwd === cwd ? 'true' : undefined}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-gold-tint">
                    <Folder size={17} className="shrink-0 text-muted" />
                    <span className="text-[15px]">{p.name}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-faint">{p.cwdShort}</span>
                    <span className="shrink-0 text-[12px] text-muted">{p.cwd === cwd ? 'Open' : ago(p.updated)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
