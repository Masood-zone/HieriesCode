// API keys added in the desktop app, encrypted through Electron's safeStorage: with the user's Windows
// account (DPAPI), a key in the macOS Keychain, or the Linux keyring (GNOME Keyring, KWallet). Only this process decrypts them; the engine gets them in memory.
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

/** Why keys can't be encrypted now, or null. Without a keyring Linux falls back to a password anyone can look up, which counts as none. */
function problem(): string | null {
  if (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())) {
    return 'No system keyring was found, so the key was not saved. Install and unlock one, such as GNOME Keyring, then restart HieriesCode.';
  }
  return safeStorage.isEncryptionAvailable() ? null : 'Your system can\'t encrypt the key right now, so it was not saved.';
}

/** Replace the stored keys. Throws rather than ever writing them unencrypted. */
export function saveKeys(keys: Keys): void {
  if (!Object.keys(keys).length) { fs.rmSync(file(), { force: true }); return; }
  const wrong = problem();
  if (wrong) throw new Error(wrong);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', safeStorage.encryptString(JSON.stringify(keys)));
  fs.renameSync(file() + '.tmp', file());
}
