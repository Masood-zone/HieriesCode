// Getting your attention when you're in another tab: the tab title shows what HieriesCode is
// doing, and (if you turn it on in Settings) a browser notification says when a reply finishes or
// an approval waits. The choice is kept in this browser only. The desktop app sends its own
// notifications from outside the page (desktop/src/main/notify.ts), so these stay off there.
import { useEffect, useRef } from 'react';
import { desktop } from './platform';

const PREF = 'hieries.notify';

/** The tab title: "● title" while working, "Needs approval · title" while a card waits. */
export function tabTitle({ title, running, waiting }: { title: string | null; running: boolean; waiting: 'approval' | 'plan' | 'question' | null }): string {
  const name = title && title !== 'New session' ? `${title} · HieriesCode` : 'HieriesCode';
  if (waiting === 'approval') return `Needs approval · ${name}`;
  if (waiting === 'plan') return `Plan ready · ${name}`;
  if (waiting === 'question') return `Has a question · ${name}`;
  return running ? `● ${name}` : name;
}

export const notificationsSupported = () => !desktop && typeof window !== 'undefined' && 'Notification' in window;
export function notifyEnabled(): boolean {
  try { return notificationsSupported() && localStorage.getItem(PREF) === '1' && Notification.permission === 'granted'; } catch { return false; }
}
/** Turn notifications on (asking the browser) or off. Returns whether they are on now. */
export async function setNotify(on: boolean): Promise<boolean> {
  try {
    if (!on) { localStorage.removeItem(PREF); return false; }
    if (!notificationsSupported()) return false;
    const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (perm !== 'granted') { localStorage.removeItem(PREF); return false; }
    localStorage.setItem(PREF, '1');
    return true;
  } catch { return false; }
}

const away = () => document.hidden || !document.hasFocus();

function notify(title: string, body: string) {
  if (!notifyEnabled() || !away()) return;
  try {
    const n = new Notification(title, { body, tag: 'hieriescode', icon: '/icon.svg' });
    n.onclick = () => { window.focus(); n.close(); };
  } catch { /* some browsers only allow notifications from a service worker */ }
}

/** Keep the tab title current, and notify when a reply ends or a card starts waiting while you're away. */
export function useAttention({ title, running, waiting, waitingText }: {
  title: string | null; running: boolean; waiting: 'approval' | 'plan' | 'question' | null; waitingText?: string;
}) {
  useEffect(() => { document.title = tabTitle({ title, running, waiting }); }, [title, running, waiting]);
  useEffect(() => () => { document.title = 'HieriesCode'; }, []);

  const prev = useRef({ running, waiting });
  useEffect(() => {
    const was = prev.current;
    prev.current = { running, waiting };
    const name = title && title !== 'New session' ? title : 'HieriesCode';
    if (waiting && waiting !== was.waiting) notify(waiting === 'plan' ? 'Plan ready for review' : waiting === 'question' ? 'HieriesCode has a question' : 'HieriesCode needs your approval', waitingText || name);
    else if (was.running && !running && !waiting) notify('HieriesCode finished', name);
  }, [running, waiting, title, waitingText]);
}
