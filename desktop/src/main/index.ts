// HieriesCode for Windows: one window over the same engine and front end as `h-chat web`.
import { app, BrowserWindow, dialog } from 'electron';
import { Engine } from './engine.js';
import { createWindow } from './window.js';
import { readState } from './store.js';

let win: BrowserWindow | null = null;
let engine: Engine | null = null;
let quitting = false;

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  app.on('second-instance', showWindow);
  await app.whenReady();

  engine = new Engine(readState().lastFolder ?? app.getPath('home'));
  try { await engine.start(); } catch (e) {
    dialog.showErrorBox('HieriesCode could not start', e instanceof Error ? e.message : String(e));
    app.exit(1);
    return;
  }
  win = createWindow(engine);
  win.on('closed', () => { win = null; });
}

app.on('window-all-closed', () => app.quit());

app.on('before-quit', (e) => {
  if (quitting || !engine) return;
  e.preventDefault(); // the engine first: it stops running commands
  quitting = true;
  void engine.stop().finally(() => app.quit());
});

void main();
