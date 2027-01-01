import type { ReactNode } from 'react';
import { Ember } from './Ember';
import { GitBranch, PanelRight } from 'lucide-react';

/** Shown under the top bar in Plan mode (screen 05). */
export function PlanBanner() {
  return (
    <div role="status" className="flex shrink-0 items-center justify-center gap-2 border-b border-plan/20 bg-plan-tint px-6 py-2 text-[13px] text-plan">
      <span className="h-2 w-2 rounded-full bg-plan" />
      Plan mode: HieriesCode is exploring read-only. Nothing will change until you approve a plan.
    </div>
  );
}

/** Shown under the top bar in UltraCode mode. A brief notice: App.tsx unmounts it after 2 s,
    and banner-fade brings it to opacity 0 just before that so it doesn't pop out. */
export function UltraBanner() {
  return (
    <div role="status" className="banner-fade flex shrink-0 items-center justify-center gap-2 border-b border-danger/20 bg-danger-tint px-6 py-2 text-[13px] text-danger">
      <Ember size={14} />
      UltraCode: nothing asks for approval. HieriesCode can run any command and change files outside this project.
    </div>
  );
}

export function TopBar({ title, cwd, branch, panelOpen, onPanel }: { title: string; cwd: string | null; branch: string | null; panelOpen?: boolean; onPanel?: () => void }) {
  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border px-6">
      <h1 className="min-w-0 truncate font-display text-[18px] font-semibold">{title}</h1>
      {cwd && <Chip icon={null} mono title={cwd}>{cwd}</Chip>}
      {branch && <Chip icon={<GitBranch size={13} />} mono title="Git branch">{branch}</Chip>}
      <span className="ml-auto" />
      {onPanel && (
        <button type="button" onClick={onPanel} aria-label={panelOpen ? 'Hide side panel' : 'Show side panel'} aria-pressed={panelOpen} title="Session, changes, plan and files"
          className={`rounded-control p-2 ${panelOpen ? 'bg-sidebar text-text' : 'text-muted hover:bg-sidebar hover:text-text'}`}><PanelRight size={18} /></button>
      )}
    </header>
  );
}

function Chip({ icon, mono, title, children }: { icon: ReactNode; mono?: boolean; title?: string; children: ReactNode }) {
  return (
    <span title={title} className={`inline-flex max-w-[320px] shrink-0 items-center gap-1.5 truncate rounded-control border border-border bg-surface px-2.5 py-1 text-[12.5px] text-muted ${mono ? 'font-mono' : ''}`}>
      {icon}<span className="truncate">{children}</span>
    </span>
  );
}
