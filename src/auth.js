// Login. `h-chat login` checks an API key with the provider and saves it in
// ~/.hierieschat/config.json, which only your user account can read. The published package
// reads keys only from there and from real environment variables: it never loads .env files, so
// you have to log in before you can use it. A git checkout (development) still reads .env files too.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.js';

export const CREDENTIALS_FILE = path.join(HOME, 'config.json');

/** Keys you can log in with that don't belong to a model provider (web search). */
export const EXTRA_LOGINS = {
  brave: { id: 'brave', name: 'Brave Search', keyEnv: 'BRAVE_API_KEY', site: 'https://brave.com/search/api' },
  tavily: { id: 'tavily', name: 'Tavily', keyEnv: 'TAVILY_API_KEY', site: 'https://app.tavily.com' },
};

/** True when HieriesChat runs from a git checkout rather than an installed package. */
export const isDevCheckout = (dir) => fs.existsSync(path.join(dir, '.git'));

/** The saved keys: { ENV_NAME: key }. */
export function loadCredentials() {
  try {
    const keys = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8'))?.keys;
    return keys && typeof keys === 'object' ? keys : {};
  } catch {
    return {};
  }
}

function writeCredentials(keys) {
  if (!Object.keys(keys).length) { fs.rmSync(CREDENTIALS_FILE, { force: true }); return; }
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify({ keys }, null, 2) + '\n', { mode: 0o600 });
  try { fs.chmodSync(CREDENTIALS_FILE, 0o600); } catch { /* not supported on this file system */ }
}

export function saveKey(envName, key) {
  writeCredentials({ ...loadCredentials(), [envName]: key });
  return CREDENTIALS_FILE;
}

/** Forget one saved key, or all of them when envName is omitted. Returns the names removed. */
export function removeKeys(envName) {
  const keys = loadCredentials();
  const removed = envName ? (envName in keys ? [envName] : []) : Object.keys(keys);
  for (const k of removed) delete keys[k];
  writeCredentials(keys);
  return removed;
}

/** Put the saved keys into process.env. Variables already set in the environment win. */
export function applyCredentials() {
  for (const [k, v] of Object.entries(loadCredentials())) {
    if (typeof v === 'string' && v && !process.env[k]) process.env[k] = v;
  }
}

const hidden = new Set();
/** Keep these variables away from the commands, hooks and servers the agent starts (the desktop app's stored keys). */
export function hideFromCommands(names) { for (const n of names) hidden.add(n); }
/** The environment for a program the agent starts. */
export function commandEnv() {
  if (!hidden.size) return process.env;
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !hidden.has(k)));
}

/** Where keys are kept unless the host brings its own place (the desktop app encrypts them). */
export const fileKeyStore = { load: loadCredentials, save: saveKey, remove: removeKeys };

/** "nvapi-…abcd": enough to recognise a key without revealing it. */
export const maskKey = (k) => (String(k).length > 12 ? `${String(k).slice(0, 6)}…${String(k).slice(-4)}` : '••••');

/**
 * Who `h-chat login <id>` logs in to: a provider with a key, "nvidia-<name>" for an extra NVIDIA
 * key (saved as NVIDIA_API_KEY_<NAME>), or a web search service. Returns null for anything else.
 */
export function loginTarget(id, providers) {
  id = String(id || 'nvidia').toLowerCase();
  if (EXTRA_LOGINS[id]) return EXTRA_LOGINS[id];
  const p = providers[id];
  if (p && p.keyEnv && !p.local) return p;
  const m = /^nvidia-([a-z0-9][a-z0-9-]*)$/.exec(id);
  if (m && providers.nvidia) {
    const keyEnv = 'NVIDIA_API_KEY_' + m[1].toUpperCase().replace(/-/g, '_');
    return { ...providers.nvidia, id, name: `NVIDIA NIM (${m[1]})`, keyEnv };
  }
  return null;
}

/** Read a key typed in the terminal without showing it (each character shows as *). */
export function askHidden(question) {
  const { stdin, stdout } = process;
  return new Promise((resolve, reject) => {
    let s = '';
    const finish = (err) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (err) reject(err); else resolve(s.trim());
    };
    const onData = (chunk) => {
      for (const ch of String(chunk).replace(/\x1b\[20[01]~/g, '')) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003' || ch === '\u001b') return finish(new Error('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') {
          if (s) { s = s.slice(0, -1); stdout.write('\b \b'); }
          continue;
        }
        if (ch < ' ') continue;
        s += ch;
        stdout.write('*');
      }
    };
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });
}

/** Everything piped into stdin (for `echo $KEY | h-chat login`). */
export async function readPiped() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s.trim();
}
