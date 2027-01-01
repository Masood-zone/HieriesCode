import { useEffect, useState } from 'react';
import { Hourglass } from 'lucide-react';
import type { Activity } from '../transcript';
import { Ember } from './Ember';
import { fmtDuration, fmtTokens } from './blocks';

const TOOL_VERBS: Record<string, string> = {
  read_file: 'Reading', list_dir: 'Listing', search: 'Searching', write_file: 'Writing', append_file: 'Writing',
  edit_file: 'Editing', move_file: 'Moving', run_command: 'Running', web_fetch: 'Fetching', web_search: 'Searching the web',
  todo_write: 'Updating tasks', use_skill: 'Loading a skill', task: 'Infantry working', exit_plan_mode: 'Presenting the plan',
  send_cavalry: 'Cavalry working', send_infantry: 'Infantry working',
};

export function activityLabel(a: Activity, now: number): { label: string; detail?: string } {
  switch (a.phase) {
    case 'thinking': return { label: 'Thinking…' };
    case 'writing': return { label: 'Writing…' };
    case 'preparing': return { label: `${TOOL_VERBS[a.tool] ?? 'Preparing'}…`, detail: a.path ?? undefined };
    case 'tool': {
      const detail = String(a.input.path ?? a.input.command ?? a.input.url ?? a.input.query ?? a.input.description ?? '').split('\n')[0];
      return { label: `${TOOL_VERBS[a.tool] ?? a.tool}…`, detail: detail || undefined };
    }
    case 'retrying': return { label: `Retrying in ${Math.max(0, Math.ceil((a.until - now) / 1000))}s…`, detail: a.reason };
    default: return { label: 'Waiting for the model…' };
  }
}

/** The line over the composer while a turn runs (screen 03). Time is counted from the turn's start. */
export function StatusStrip({ activity, turnStart, outChars, skew, waiting = null, forces = null }: {
  activity: Activity; turnStart: number | null; outChars: number; skew: number;
  /** What the Cavalry and Infantry are doing, e.g. "Cavalry: refactor auth · 2 Infantry working". */
  forces?: string | null;
  /** Set while a card waits for the user: "Waiting for your approval…". */
  waiting?: string | null;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const serverNow = now + skew;
  const base = waiting ? { label: waiting, detail: undefined } : activityLabel(activity, serverNow);
  const { label, detail } = forces && !waiting ? { label: 'Agents working…', detail: forces } : base;
  const elapsed = turnStart ? Math.max(0, serverNow - turnStart) : 0;
  return (
    <div className="flex items-center gap-2 px-2 pb-2 text-[13px]">
      {/* Announce what it is doing, not the timer ticking every second. */}
      <span role="status" className="sr-only">{label}</span>
      {waiting ? <Hourglass size={14} className="text-gold-text" aria-hidden /> : <Ember size={15} lit className="text-gold" />}
      <span className="font-medium text-text" aria-hidden>{label}</span>
      {detail && <span className="truncate font-mono text-[12px] text-muted">{detail}</span>}
      <span className="shrink-0 text-muted">{fmtDuration(elapsed)}{outChars > 0 ? ` · ${fmtTokens(Math.round(outChars / 4))} tokens` : ''}</span>
      <span className="ml-auto shrink-0 text-[12px] text-faint">Esc to stop</span>
    </div>
  );
}
