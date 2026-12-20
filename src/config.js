// Settings and environment loading.
//   ~/.hierieschat/settings.json            user settings (theme, model, … saved here by /theme, /model)
//   <project>/.hierieschat/settings.json    project settings (commit these)
//   <project>/.hierieschat/settings.local.json  personal project overrides (don't commit)
// Later files win. Objects merge deeply; arrays (hooks, permissions.allow, …) are concatenated.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Before the rename to Hieries the data folder was ~/.heireischat. Move it once so settings, keys and sessions survive.
function migrateLegacyHome() {
  const oldDir = path.join(os.homedir(), '.heireischat');
  const newDir = path.join(os.homedir(), '.hierieschat');
  try {
    if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) fs.renameSync(oldDir, newDir);
  } catch {
    // Could not move it (locked or read-only): carry on with the new empty folder.
  }
  return newDir;
}

export const HOME = process.env.HIERIES_CONFIG_DIR || migrateLegacyHome();
export const HOME_DIR = HOME; // alias used by sessions.js
export const USER_SETTINGS = path.join(HOME, 'settings.json');
// Projects set up before the rename keep working: use .heireischat when only that folder exists.
export const projectDir = (cwd) => {
  const next = path.join(cwd, '.hierieschat');
  const legacy = path.join(cwd, '.heireischat');
  return !fs.existsSync(next) && fs.existsSync(legacy) ? legacy : next;
};

/** Problems found while reading settings files, shown once at startup. */
export const warnings = [];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') warnings.push(`Ignored ${file}: ${e.message}`);
    return null;
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    if (Array.isArray(v) && Array.isArray(out[k])) out[k] = [...out[k], ...v];
    else if (isObj(v) && isObj(out[k])) out[k] = merge(out[k], v);
    else out[k] = v;
  }
  return out;
}

/** Merged settings for this folder. `_sources` lists the files that were read.
 *  Claude-style settings (~/.claude/settings.json, <project>/.claude/settings.json and
 *  settings.local.json — where claude-code-templates writes hooks) are read first, so your own
 *  settings win. */
export function loadSettings(cwd) {
  const files = [
    path.join(os.homedir(), '.claude', 'settings.json'),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(cwd, '.claude', 'settings.local.json'),
    USER_SETTINGS,
    path.join(projectDir(cwd), 'settings.json'),
    path.join(projectDir(cwd), 'settings.local.json'),
  ];
  let settings = {};
  const sources = [];
  for (const f of files) {
    const s = readJson(f);
    if (s) { settings = merge(settings, s); sources.push(f); }
  }
  Object.defineProperty(settings, '_sources', { value: sources, enumerable: false });
  return settings;
}

/** Save one top-level key in the user settings file, keeping everything else. */
export function saveUserSetting(key, value) {
  const s = readJson(USER_SETTINGS) ?? {};
  if (value === undefined) delete s[key];
  else s[key] = value;
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(USER_SETTINGS, JSON.stringify(s, null, 2) + '\n');
}

/** Add value to a list in the user settings file (if it isn't there yet). Returns true if added. */
export function addUserSettingItem(key, value) {
  const s = readJson(USER_SETTINGS) ?? {};
  const list = Array.isArray(s[key]) ? s[key] : [];
  if (list.includes(value)) return false;
  saveUserSetting(key, [...list, value]);
  return true;
}

/**
 * Load .env files. Variables already set in the environment win, and earlier folders win
 * over later ones (process.loadEnvFile never overwrites).
 */
export function loadEnv(dirs) {
  const seen = new Set();
  for (const dir of dirs) {
    const f = path.resolve(dir, '.env');
    if (seen.has(f.toLowerCase())) continue;
    seen.add(f.toLowerCase());
    try { process.loadEnvFile(f); } catch { /* no .env there */ }
  }
}

/** A copy of the settings that is safe to print: anything that looks like a secret is masked. */
export function maskSecrets(v, key = '') {
  if (Array.isArray(v)) return v.map((x) => maskSecrets(x));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskSecrets(x, k)]));
  if (typeof v === 'string' && /key|token|secret|password/i.test(key) && !/env$/i.test(key)) return '••••' + v.slice(-4);
  return v;
}
