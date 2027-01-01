// Everything the page may ask the desktop shell for. Typed, named calls only: no generic IPC.
import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('hieries', { kind: 'desktop' });
