// Answers the page's calls (preload/index.cts). Every call is checked to come from the engine's own
// page in the main window, and every argument is checked: the page shows text a model wrote.
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { CHANNEL, type Connection, type Prefs } from '../shared/types.js';
import type { Engine } from './engine.js';
import { lastFolder, prefs, saveState } from './store.js';
import { paintTitleBar } from './window.js';

type Call = IpcMainEvent | IpcMainInvokeEvent;

/** Editors that register a link type taking /path:line:column. */
const EDITORS = ['vscode', 'cursor', 'windsurf', 'vscode-insiders'];

/** An existing absolute path, or an error the page can show. */
function existing(file: unknown): string {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Not a full path.');
  const full = path.resolve(file);
  // A \\server\share path would make Windows sign in to that server, so a model's text can't ask for one.
  if (full.startsWith('\\\\')) throw new Error('Network paths can\'t be opened from here.');
  if (!fs.existsSync(full)) throw new Error(`${full} doesn't exist any more.`);
  return full;
}

/** Opens the file in the user's editor; without a known one, shows it in its folder. Never runs the file. */
async function openInEditor(file: unknown, line: unknown): Promise<void> {
  const full = existing(file);
  const at = Number.isInteger(line) && Number(line) > 0 ? `:${Number(line)}` : '';
  const scheme = EDITORS.find((s) => app.getApplicationNameForProtocol(`${s}://`));
  if (!scheme) { shell.showItemInFolder(full); return; }
  // C:\a\b gives file/C:/a/b and /a/b gives file/a/b: two slashes there would name a network host.
  const parts = full.split(path.sep).map((p, i) => (i ? encodeURIComponent(p) : p));
  await shell.openExternal(`${scheme}://file/${parts.filter(Boolean).join('/')}${at}`);
}

export function answerPage(engine: Engine, window: () => BrowserWindow | null): void {
  const fromPage = (e: Call): boolean => {
    const win = window();
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return false;
    try { return new URL(e.senderFrame.url).origin === engine.origin; } catch { return false; }
  };
  const handle = (channel: string, run: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, (e, ...args: unknown[]) => {
      if (!fromPage(e)) throw new Error('Not allowed.');
      return run(...args);
    });
  };
  const listen = (channel: string, run: (...args: unknown[]) => void) => {
    ipcMain.on(channel, (e, ...args: unknown[]) => { if (fromPage(e)) run(...args); });
  };

  ipcMain.on(CHANNEL.connection, (e) => {
    const c: Connection | null = fromPage(e) ? { token: engine.token, folder: lastFolder(), version: app.getVersion() } : null;
    e.returnValue = c;
  });

  handle(CHANNEL.pickFolder, async () => {
    const win = window();
    const options: Electron.OpenDialogOptions = { title: 'Choose a project folder', buttonLabel: 'Open folder', properties: ['openDirectory', 'createDirectory'], defaultPath: lastFolder() ?? app.getPath('home') };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return r.canceled ? null : r.filePaths[0] ?? null;
  });
  handle(CHANNEL.openInEditor, openInEditor);
  handle(CHANNEL.reveal, (file) => shell.showItemInFolder(existing(file)));
  handle(CHANNEL.getPrefs, () => prefs());
  handle(CHANNEL.setPrefs, (change) => {
    const c = (change && typeof change === 'object' ? change : {}) as Partial<Prefs>;
    const next = prefs();
    for (const k of ['closeToTray', 'notifications'] as const) if (typeof c[k] === 'boolean') next[k] = c[k];
    saveState({ prefs: next });
    return next;
  });
  listen(CHANNEL.folderOpened, (cwd) => {
    if (typeof cwd === 'string' && path.isAbsolute(cwd)) saveState({ lastFolder: cwd });
  });
  listen(CHANNEL.theme, (choice, dark) => {
    if (choice !== 'system' && choice !== 'light' && choice !== 'dark') return;
    nativeTheme.themeSource = choice; // menus and dialogs match the page
    saveState({ theme: choice, dark: dark === true });
    const win = window();
    if (win) paintTitleBar(win);
  });
}
