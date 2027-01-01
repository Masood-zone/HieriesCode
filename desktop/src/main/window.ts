// The one window. The page is the engine's own front end, so it gets no Node access and can go nowhere else.
import { BrowserWindow, nativeTheme, screen, shell, type WebContents } from 'electron';
import type { Engine } from './engine.js';
import { paths } from './paths.js';
import { readState, saveState } from './store.js';

const MIN = { width: 768, height: 560 };
const DEFAULT = { width: 1440, height: 900 };

/** The saved size, if it is still on a screen that is connected. */
function savedBounds(): Electron.Rectangle | { width: number; height: number } {
  const b = readState().bounds;
  const area = screen.getPrimaryDisplay().workAreaSize;
  const size = { width: Math.min(b?.width ?? DEFAULT.width, area.width), height: Math.min(b?.height ?? DEFAULT.height, area.height) };
  if (!b || b.x === undefined || b.y === undefined) return size;
  const { x, y } = b;
  const visible = screen.getAllDisplays().some(({ workArea: w }) => x + 100 > w.x && x < w.x + w.width - 100 && y >= w.y - 10 && y < w.y + w.height - 50);
  return visible ? { x, y, width: b.width, height: b.height } : size;
}

const isWeb = (url: string): boolean => { try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; } };

/** Only the engine's own page may load here. Web links open in the default browser; nothing else opens at all. */
function lockDown(contents: WebContents, engine: Engine): void {
  const own = (url: string): boolean => { try { return new URL(url).origin === engine.origin; } catch { return false; } };
  contents.setWindowOpenHandler(({ url }) => {
    if (isWeb(url) && !own(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e) => {
    if (own(e.url)) return;
    e.preventDefault();
    if (isWeb(e.url)) void shell.openExternal(e.url);
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
  const allowed = new Set(['notifications', 'clipboard-sanitized-write']);
  contents.session.setPermissionRequestHandler((_wc, permission, done) => done(allowed.has(permission)));
  contents.session.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

/** Title bar height; the page's own bar (web/src/components/TitleBar.tsx) is as tall. */
const TITLE_BAR = 40;
const MAC = process.platform === 'darwin';
/** --color-bg, --color-sidebar and --color-text from web/src/index.css, for the part the system paints. */
const COLOURS = {
  light: { page: '#fbf9f4', bar: '#f5f1e6', symbols: '#14213d' },
  dark: { page: '#15171e', bar: '#1a1d26', symbols: '#ece9e0' },
};
function colours() {
  const { theme, dark } = readState();
  const isDark = !theme || theme === 'system' ? nativeTheme.shouldUseDarkColors : !!dark;
  return COLOURS[isDark ? 'dark' : 'light'];
}

/** Give the window buttons the page's theme. A Mac draws its own. */
export function paintTitleBar(win: BrowserWindow): void {
  const c = colours();
  win.setBackgroundColor(c.page);
  if (!MAC) win.setTitleBarOverlay({ color: c.bar, symbolColor: c.symbols, height: TITLE_BAR });
}

export function createWindow(engine: Engine): BrowserWindow {
  const c = colours();
  const win = new BrowserWindow({
    ...savedBounds(),
    minWidth: MIN.width, minHeight: MIN.height,
    show: false, title: 'HieriesCode', autoHideMenuBar: true,
    backgroundColor: c.page, titleBarStyle: 'hidden',
    ...(MAC ? { trafficLightPosition: { x: 14, y: 13 } } : { titleBarOverlay: { color: c.bar, symbolColor: c.symbols, height: TITLE_BAR } }),
    webPreferences: { preload: paths.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: true },
  });
  if (readState().bounds?.maximized) win.maximize();
  lockDown(win.webContents, engine);
  win.once('ready-to-show', () => win.show());
  win.on('close', () => saveState({ bounds: { ...win.getNormalBounds(), maximized: win.isMaximized() } }));
  void win.loadURL(engine.origin); // the page gets its token from the preload script
  return win;
}
