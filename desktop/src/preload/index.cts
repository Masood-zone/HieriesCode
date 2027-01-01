// Everything the page may ask the desktop shell for. Typed, named calls only: no generic IPC.
// A sandboxed preload can't load other files, so the channel names are repeated from shared/types.ts
// (main/ipc.ts answers them).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Command, Connection, Prefs } from '../shared/types.js' with { 'resolution-mode': 'import' };

const connection = ipcRenderer.sendSync('hieries:connection') as Connection | null;

contextBridge.exposeInMainWorld('hieries', {
  kind: 'desktop',
  version: connection?.version ?? null,
  /** 'win32', 'darwin' or 'linux'. */
  platform: process.platform,
  token: connection?.token ?? null,
  /** The project folder that was open last, if it still exists. */
  folder: connection?.folder ?? null,

  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('hieries:pick-folder') as Promise<string | null>,
  folderOpened: (cwd: string): void => ipcRenderer.send('hieries:folder-opened', cwd),
  openInEditor: (file: string, line?: number): Promise<void> => ipcRenderer.invoke('hieries:open-in-editor', file, line) as Promise<void>,
  revealInFolder: (file: string): Promise<void> => ipcRenderer.invoke('hieries:reveal', file) as Promise<void>,
  setTheme: (choice: 'system' | 'light' | 'dark', dark: boolean): void => ipcRenderer.send('hieries:theme', choice, dark),
  getPrefs: (): Promise<Prefs> => ipcRenderer.invoke('hieries:get-prefs') as Promise<Prefs>,
  setPrefs: (change: Partial<Prefs>): Promise<Prefs> => ipcRenderer.invoke('hieries:set-prefs', change) as Promise<Prefs>,
  onCommand: (run: (command: Command) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, command: Command) => run(command);
    ipcRenderer.on('hieries:command', listener);
    return () => { ipcRenderer.off('hieries:command', listener); };
  },
});
