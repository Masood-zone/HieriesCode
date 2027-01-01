// The HieriesCode desktop app: one window over the same engine and front end as `h-chat web`, and a tray
// icon that keeps running replies alive while the window is closed.
import { app, BrowserWindow, dialog, nativeTheme, powerMonitor, shell } from 'electron';
import { CHANNEL, type Activity, type Command } from '../shared/types.js';
import { Engine } from './engine.js';
import { answerPage } from './ipc.js';
import { setMacMenu } from './menu.js';
import { notices, show as notify } from './notify.js';
import { adoptShellPath } from './shellpath.js';
import { lastFolder, prefs, readState, saveState } from './store.js';
import { AppTray } from './tray.js';
import { watchReleases, type Release } from './update.js';
import { createWindow } from './window.js';

const APP_ID = 'com.hieriestech.hieriescode'; // electron-builder.yml's appId, for the backup installer; the Store package brings its own

let win: BrowserWindow | null = null;
let tray: AppTray | null = null;
let engine: Engine | null = null;
let activity: Activity[] = [];
/** 'asking' while the "a reply is running" question is open; 'yes' once nothing may hold the window open. */
let quitting: 'no' | 'asking' | 'yes' = 'no';
let stopped = false;

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** A full-screen Mac window has to leave its own space first, or it leaves a black screen behind. */
function hideWindow(): void {
  if (process.platform !== 'darwin' || !win?.isFullScreen()) { win?.hide(); return; }
  win.once('leave-full-screen', () => win?.hide());
  win.setFullScreen(false);
}

function toggleWindow(): void {
  if (win?.isVisible() && !win.isMinimized()) hideWindow(); else showWindow();
}

function command(c: Command): void {
  showWindow();
  win?.webContents.send(CHANNEL.command, c);
}

const openRelease = (r: Release): void => { void shell.openExternal(r.url); };

/** Quit, asking first when that would stop a reply. */
async function quit(): Promise<void> {
  if (quitting !== 'no') return;
  const running = activity.filter((s) => s.running);
  if (running.length) {
    quitting = 'asking';
    showWindow();
    const options: Electron.MessageBoxOptions = {
      type: 'question', title: 'Quit HieriesCode', noLink: true, defaultId: 1, cancelId: 1,
      message: running.length === 1 ? 'A reply is still running.' : `${running.length} replies are still running.`,
      detail: 'Quitting stops it, along with any command it started. What is done so far is kept.',
      buttons: ['Stop and quit', 'Keep running'],
    };
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response !== 0) { quitting = 'no'; return; }
  }
  quitting = 'yes';
  app.quit();
}

function openWindow(e: Engine): void {
  win = createWindow(e);
  win.on('close', (event) => {
    if (quitting === 'yes') return;
    event.preventDefault();
    if (!tray || !prefs().closeToTray) { void quit(); return; }
    hideWindow();
    if (!readState().trayExplained) { tray.explain(); saveState({ trayExplained: true }); }
  });
  // Windows is shutting down or signing out (or the Store is updating the app): never hold that up.
  win.on('query-session-end', () => { quitting = 'yes'; });
  win.on('closed', () => { win = null; });
}

function watch(e: Engine): void {
  e.on('activity', (now) => {
    const news = notices(activity, now);
    activity = now;
    tray?.setActivity(now);
    if (!prefs().notifications || (win?.isVisible() && win.isFocused())) return; // on Linux a hidden window may still count as focused
    for (const n of news) notify(n, () => command({ type: 'open-session', id: n.id, cwd: n.cwd }));
  });
  e.on('recent', (sessions) => tray?.setRecent(sessions));
  e.on('up', ({ moved }) => {
    if (moved) void win?.loadURL(e.origin);
    else win?.webContents.send(CHANNEL.command, { type: 'engine-restarted' } satisfies Command);
  });
  e.on('dead', (message) => {
    dialog.showErrorBox('HieriesCode stopped working', `${message} Start HieriesCode again. Your conversations are saved.`);
    quitting = 'yes';
    app.quit();
  });
}

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) { app.exit(0); return; }
  app.on('second-instance', showWindow);
  app.on('activate', showWindow); // the Dock icon on a Mac
  await Promise.all([app.whenReady(), adoptShellPath()]);
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { quitting = 'yes'; }); // what query-session-end is on Windows
  if (process.platform === 'darwin') setMacMenu(() => command({ type: 'settings' }));
  if (process.platform === 'win32' && !process.windowsStore) app.setAppUserModelId(APP_ID); // so Windows shows notifications under our name
  nativeTheme.themeSource = readState().theme ?? 'system';

  engine = new Engine(lastFolder() ?? app.getPath('home'));
  tray = new AppTray({
    toggle: toggleWindow, show: showWindow, command, openRelease,
    stopTurn: (id) => engine?.stopTurn(id),
    quit: () => void quit(),
  });
  watch(engine);
  try { await engine.start(); } catch (e) {
    dialog.showErrorBox('HieriesCode could not start', e instanceof Error ? e.message : String(e));
    app.exit(1);
    return;
  }
  answerPage(engine, () => win);
  openWindow(engine);
  watchReleases((r) => {
    tray?.setRelease(r);
    notify({ id: 'release', cwd: '', title: `HieriesCode ${r.version} is available`, body: 'Click to see what changed and download it.' }, () => openRelease(r));
  });
}

app.on('window-all-closed', () => app.quit());

app.on('before-quit', (e) => {
  if (stopped) return;
  e.preventDefault();
  if (quitting !== 'yes') { void quit(); return; }
  stopped = true;
  // The engine first: it stops running commands.
  void (engine?.stop() ?? Promise.resolve()).finally(() => { tray?.destroy(); app.quit(); });
});

void main();
