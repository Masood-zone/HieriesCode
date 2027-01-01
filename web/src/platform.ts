// Things a native shell does better than a browser. In the browser the fallbacks below apply; the
// desktop app's preload script (desktop/src/preload/index.cts) provides window.hieries.

export interface DesktopPrefs { closeToTray: boolean; notifications: boolean }

/** What the shell asks the page to do: from the tray, a notification, or after the engine came back. */
export type DesktopCommand =
  | { type: 'new-session' }
  | { type: 'open-session'; id: string; cwd: string }
  | { type: 'settings' }
  | { type: 'engine-restarted' };

export interface DesktopApi {
  kind: 'desktop';
  version: string | null;
  /** 'win32', 'darwin' or 'linux'. */
  platform: string;
  token: string | null;
  /** The project folder that was open last, if it still exists. */
  folder: string | null;
  pickFolder(): Promise<string | null>;
  folderOpened(cwd: string): void;
  openInEditor(path: string, line?: number): Promise<void>;
  revealInFolder(path: string): Promise<void>;
  setTheme(choice: 'system' | 'light' | 'dark', dark: boolean): void;
  getPrefs(): Promise<DesktopPrefs>;
  setPrefs(change: Partial<DesktopPrefs>): Promise<DesktopPrefs>;
  onCommand(run: (command: DesktopCommand) => void): () => void;
}

declare global { interface Window { hieries?: DesktopApi } }

/** The desktop shell, or null in a browser. */
export const desktop: DesktopApi | null = typeof window !== 'undefined' && window.hieries?.kind === 'desktop' ? window.hieries : null;

type System = 'win32' | 'darwin' | 'linux';
/** What the app calls things on each system. */
const WORDS: Record<System, { name: string; lock: string; tray: string; trayNote: string }> = {
  win32: { name: 'Windows', lock: 'encrypted with your Windows account', tray: 'tray', trayNote: 'right-click its tray icon and choose Quit' },
  darwin: { name: 'Mac', lock: 'encrypted with your Mac’s Keychain', tray: 'menu bar', trayNote: 'click its menu bar icon and choose Quit' },
  linux: { name: 'Linux', lock: 'encrypted with your system keyring', tray: 'tray', trayNote: 'choose Quit in its tray menu' },
};
/** The computer the desktop app runs on. */
export const system: System = desktop && desktop.platform in WORDS ? desktop.platform as System : 'win32';
export const words = WORDS[system];

export const platform = {
  kind: (desktop ? 'desktop' : 'web') as 'web' | 'desktop',

  /** Copy text (a path, a command). Resolves false when the browser refuses. */
  async copy(text: string): Promise<boolean> {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  },

  /** Web has no folder picker: the user types a path instead. */
  pickFolder: (desktop ? () => desktop.pickFolder() : null) as null | (() => Promise<string | null>),

  /** Web can't open an editor: offer copy-path instead. */
  openInEditor: (desktop ? (path, line) => desktop.openInEditor(path, line) : null) as null | ((path: string, line?: number) => Promise<void>),
};
