// Where things are, in development (the repo) and in the installed app (resources/, read-only).
import path from 'node:path';
import fs from 'node:fs';
import { app } from 'electron';

const dist = path.join(import.meta.dirname, '..');
const repo = path.join(app.getAppPath(), '..');
const packaged = app.isPackaged;

export const paths = {
  preload: path.join(dist, 'preload', 'index.cjs'),
  engineHost: path.join(dist, 'engine', 'host.mjs'),
  /** src/, skills/, commands/, agents/ and node_modules/ of the agent. */
  engineDir: packaged ? path.join(process.resourcesPath, 'engine') : repo,
  trayIcons: path.join(dist, 'icons', 'tray'),
  /** The Fire language's tool (scripts/fetch-fire.mjs); it exists for Windows x64 only. */
  fire: packaged ? path.join(process.resourcesPath, 'fire', 'fire.exe') : path.join(app.getAppPath(), 'vendor', 'fire', 'fire.exe'),
  /** The built front end. */
  webDir: packaged ? path.join(process.resourcesPath, 'engine', 'web', 'dist') : path.join(repo, 'web', 'dist'),
};

export const hasFire = (): boolean => fs.existsSync(paths.fire);
