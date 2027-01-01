// Dark mode: follows the system theme by default; the choice is kept in this browser only
// (like notifications), not in the settings file the terminal reads. The .dark class on <html>
// swaps the colour tokens in index.css; index.html applies it before first paint to avoid a flash.
import { desktop } from './platform';

export type Theme = 'system' | 'light' | 'dark';

const KEY = 'hieries.theme';
const listeners = new Set<(t: Theme) => void>();

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch { /* private mode: fall through to system */ }
  return 'system';
}

export function systemDark(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Whether the page should be dark right now, for the given (or stored) theme choice. */
export function isDark(t: Theme = getTheme()): boolean {
  return t === 'dark' || (t === 'system' && systemDark());
}

/** Put the .dark class and the color-scheme on <html>. Safe to call any time. */
export function applyTheme(): void {
  const dark = isDark();
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  desktop?.setTheme(getTheme(), dark); // the window's own buttons and menus
}

export function setTheme(t: Theme): void {
  try { localStorage.setItem(KEY, t); } catch { /* ignore */ }
  applyTheme();
  for (const fn of listeners) fn(t);
}

/** Follow the OS while the choice is "system". Call once at boot. */
export function watchSystemTheme(): void {
  if (typeof matchMedia === 'undefined') return;
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getTheme() !== 'system') return;
    applyTheme();
    for (const fn of listeners) fn('system');
  });
}

/** Subscribe to theme changes (your own setTheme calls and OS changes under "system"). */
export function onThemeChange(fn: (t: Theme) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
