// API keys added in the desktop app, encrypted with the user's Windows account (DPAPI, through
// Electron's safeStorage). Only this process decrypts them; the engine gets them in memory.
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

export type Keys = Record<string, string>;

const file = () => path.join(app.getPath('userData'), 'keys.bin');

/** The stored keys. A file that can't be decrypted (copied from another PC or account) counts as none. */
export function loadKeys(): Keys {
  let sealed: Buffer;
  try { sealed = fs.readFileSync(file()); } catch { return {}; }
  try {
    const v: unknown = JSON.parse(safeStorage.decryptString(sealed));
    if (!v || typeof v !== 'object') return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch (e) {
    console.error('The stored keys could not be read:', e instanceof Error ? e.message : e);
    return {};
  }
}

/** Replace the stored keys. Throws rather than ever writing them unencrypted. */
export function saveKeys(keys: Keys): void {
  if (!Object.keys(keys).length) { fs.rmSync(file(), { force: true }); return; }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows can\'t encrypt the key right now, so it was not saved.');
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', safeStorage.encryptString(JSON.stringify(keys)));
  fs.renameSync(file() + '.tmp', file());
}
