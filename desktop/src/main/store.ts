// Small settings of the window itself (size, port, last folder), kept in the app's own data folder.
// Everything about the agent stays in ~/.hierieschat, shared with the CLI.
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { Prefs } from '../shared/types.js';

export interface DesktopState {
  /** The engine's port. Kept the same between runs: the page's drafts and theme belong to its address. */
  port?: number;
  bounds?: { x?: number; y?: number; width: number; height: number; maximized: boolean };
  /** The project folder that was open last. */
  lastFolder?: string;
  prefs?: Partial<Prefs>;
  /** The page's theme choice, and whether that is dark now: the window is painted before the page loads. */
  theme?: 'system' | 'light' | 'dark';
  dark?: boolean;
  /** The user agreed to send messages to online providers. */
  online?: boolean;
  /** The "still running in the tray" message was shown. */
  trayExplained?: boolean;
}

const file = () => path.join(app.getPath('userData'), 'desktop.json');
let state: DesktopState | null = null;

export function readState(): DesktopState {
  if (!state) {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(file(), 'utf8'));
      state = v && typeof v === 'object' ? v as DesktopState : {};
    } catch { state = {}; }
  }
  return state;
}

export function saveState(change: Partial<DesktopState>): void {
  state = { ...readState(), ...change };
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file() + '.tmp', JSON.stringify(state, null, 2));
    fs.renameSync(file() + '.tmp', file()); // never leaves a half-written file behind
  } catch (e) { console.error('Could not save desktop.json:', e); }
}

export const prefs = (): Prefs => ({ closeToTray: true, notifications: true, ...readState().prefs });

/** The folder that was open last, if it is still there. */
export function lastFolder(): string | null {
  const dir = readState().lastFolder;
  try { return dir && fs.statSync(dir).isDirectory() ? dir : null; } catch { return null; }
}
