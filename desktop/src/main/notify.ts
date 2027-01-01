// Windows notifications for finished replies and waiting questions, sent from the main process so
// they still come while the window is closed to the tray. Clicking one opens its session.
import { Notification } from 'electron';
import type { Activity } from '../shared/types.js';

export interface Notice { id: string; cwd: string; title: string; body: string }

const WAITING = { approval: 'HieriesCode needs your approval', plan: 'Plan ready for review', question: 'HieriesCode has a question' };

/** What changed between two reports that the user should hear about. Replies they stopped themselves are not news. */
export function notices(before: Activity[], now: Activity[]): Notice[] {
  const was = new Map(before.map((s) => [s.id, s]));
  const out: Notice[] = [];
  for (const s of now) {
    const old = was.get(s.id);
    const about = { id: s.id, cwd: s.cwd, body: s.title ?? 'New session' };
    if (s.waiting && s.waiting !== old?.waiting) out.push({ ...about, title: WAITING[s.waiting] });
    else if (old?.running && !s.running && s.outcome === 'done') out.push({ ...about, title: 'HieriesCode finished' });
    else if (old?.running && !s.running && s.outcome === 'error') out.push({ ...about, title: 'HieriesCode stopped with an error' });
  }
  return out;
}

const shown = new Map<string, Notification>(); // kept: a collected Notification loses its click handler

export function show(n: Notice, onClick: () => void): void {
  if (!Notification.isSupported()) return;
  shown.get(n.id)?.close(); // one per session: the newest state counts
  const note = new Notification({ title: n.title, body: n.body });
  const forget = () => { if (shown.get(n.id) === note) shown.delete(n.id); };
  note.on('click', () => { forget(); onClick(); });
  note.on('close', forget);
  shown.set(n.id, note);
  note.show();
}
