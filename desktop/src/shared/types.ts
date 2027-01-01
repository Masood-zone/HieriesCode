// What the page, the preload script and the main process say to each other.
// The page has its own copy of these shapes in web/src/platform.ts.

/** An open session, as the engine reports it (src/server.js, onActivity). */
export interface Activity {
  id: string;
  title: string | null;
  cwd: string;
  running: boolean;
  waiting: 'approval' | 'plan' | 'question' | null;
  outcome: 'done' | 'error' | 'stopped' | null;
}

export interface RecentSession { id: string; title: string | null; cwd: string }

/** What the shell asks the page to do (from the tray, a notification, or after the engine came back). */
export type Command =
  | { type: 'new-session' }
  | { type: 'open-session'; id: string; cwd: string }
  | { type: 'settings' }
  | { type: 'engine-restarted' };

export interface Prefs { closeToTray: boolean; notifications: boolean }

/** Read once when the page loads. */
export interface Connection { token: string; folder: string | null; version: string }

export const CHANNEL = {
  connection: 'hieries:connection',
  command: 'hieries:command',
  pickFolder: 'hieries:pick-folder',
  folderOpened: 'hieries:folder-opened',
  openInEditor: 'hieries:open-in-editor',
  reveal: 'hieries:reveal',
  theme: 'hieries:theme',
  getPrefs: 'hieries:get-prefs',
  setPrefs: 'hieries:set-prefs',
} as const;
