// h-chat update: update HieriesChat in place.
//   1. If the install folder is a git checkout: git pull --ff-only, then reinstall dependencies.
//   2. Otherwise, if the package is published on npm: npm install -g <package name>@latest.
//   3. Otherwise explain how to make updates possible.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { c } from './ui.js';

// npm commands run from the home folder: in the install folder npm would apply the package's own
// devEngines (pnpm only) and refuse to run.
const NPM_CWD = os.homedir();
const pkg = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return {}; } };
const version = (dir) => pkg(dir).version ?? '?';
const newer = (a, b) => {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

/** Run a shell command without blocking the event loop. Resolves { status, stdout, stderr } (status null on timeout / spawn error). */
function runFull(cmd, cwd, ms = 600_000) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ status: null, stdout: '', stderr: String(e?.message ?? e) }); }
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, ms);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ status: null, stdout, stderr: stderr || String(e.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stdout, stderr }); });
  });
}

const NETWORK_RE = /could not resolve host|unable to access|network|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|getaddrinfo|timed out/i;
const lastLines = (t, n = 6) => String(t ?? '').trim().split('\n').slice(-n).join('\n').trim();

/**
 * Update HieriesChat in place and report what happened, without printing or exiting.
 *   git checkout: git pull --ff-only, reinstall dependencies, rebuild the web app if it was built.
 *   otherwise:    npm install -g <name>@latest when the package is on npm.
 * Resolves { ok, mode, from, to, changed, error?, code?, hint?, warnings[] }.
 * code: 'dirty' | 'git' | 'install' | 'network' | 'unsupported' | 'busy'.
 */
let updating = null;
export function performUpdate(installDir, { onStep = () => {} } = {}) {
  if (updating) return updating;
  updating = doUpdate(installDir, onStep).finally(() => { updating = null; });
  return updating;
}

async function doUpdate(installDir, step) {
  const from = version(installDir);
  const warnings = [];
  const fail = (code, error, hint, mode) => ({ ok: false, mode, from, to: version(installDir), changed: false, code, error, hint, warnings });
  const done = (mode, changed) => ({ ok: true, mode, from, to: version(installDir), changed, warnings });

  if (fs.existsSync(path.join(installDir, '.git'))) {
    step('Checking for updates with git…');
    const dirty = (await runFull('git status --porcelain --untracked-files=no', installDir, 30_000)).stdout.trim();
    if (dirty) return fail('dirty', 'You have uncommitted changes in the install folder. Commit or stash them, then update again.', 'git stash && h-chat update', 'git');
    const pull = await runFull('git pull --ff-only', installDir, 120_000);
    if (pull.status !== 0) {
      const msg = pull.stderr.trim() || 'git pull failed.';
      return fail(NETWORK_RE.test(msg) ? 'network' : 'git', msg, 'cd ' + installDir + ' && git pull --ff-only', 'git');
    }
    if (/Already up to date/i.test(pull.stdout)) return done('git', false);
    const pm = fs.existsSync(path.join(installDir, 'pnpm-lock.yaml')) ? 'pnpm install' : 'npm install';
    step(`Installing dependencies (${pm})…`);
    const inst = await runFull(pm, installDir);
    if (inst.status !== 0) {
      const msg = lastLines(inst.stderr) || `${pm} failed.`;
      return fail(NETWORK_RE.test(msg) ? 'network' : 'install', msg, `cd ${installDir} && ${pm}`, 'git');
    }
    // The web app (web/dist) is a build output, not committed: rebuild it when this checkout has one.
    const webDir = path.join(installDir, 'web');
    if (fs.existsSync(path.join(webDir, 'package.json')) && fs.existsSync(path.join(webDir, 'dist'))) {
      const wpm = fs.existsSync(path.join(webDir, 'pnpm-lock.yaml')) ? 'pnpm' : 'npm';
      step('Rebuilding the web app…');
      const wi = await runFull(`${wpm} install`, webDir);
      const wb = wi.status === 0 ? await runFull(`${wpm} run build`, webDir) : wi;
      if (wb.status !== 0) warnings.push(`The web app could not be rebuilt (${lastLines(wb.stderr, 2) || 'build failed'}). Run: cd ${webDir} && ${wpm} install && ${wpm} run build`);
    } else if (fs.existsSync(path.join(webDir, 'package.json'))) {
      warnings.push(`The web app is not built in this checkout. To use h-chat web, run: cd ${webDir} && pnpm install && pnpm build`);
    }
    return done('git', true);
  }

  const name = pkg(installDir).name || 'hierieschat-cli';
  step('Checking npm for a newer version…');
  const view = await runFull(`npm view ${name} version`, NPM_CWD, 30_000);
  const latest = view.status === 0 ? view.stdout.trim() : null;
  if (latest) {
    if (!newer(latest, from)) return done('npm', false);
    step(`Updating ${from} → ${latest} with npm…`);
    const inst = await runFull(`npm install -g ${name}@latest`, NPM_CWD);
    if (inst.status !== 0) {
      const msg = lastLines(inst.stderr) || 'npm install failed.';
      return fail(NETWORK_RE.test(msg) ? 'network' : 'install', msg, `npm install -g ${name}@latest`, 'npm');
    }
    // npm replaced the files on disk: report the version it installed, not the one this process loaded.
    return { ...done('npm', true), to: version(installDir) === from ? latest : version(installDir) };
  }
  const offline = NETWORK_RE.test(view.stderr);
  return fail(offline ? 'network' : 'unsupported',
    offline ? 'Could not reach npm to look for a new version. Check your network connection.' : 'Self-update needs the install folder in git, or the package published on npm.',
    `npm install -g ${name}@latest`, 'npm');
}

/** `h-chat update`: performUpdate with console output. Resolves the exit code. */
export async function selfUpdate(installDir) {
  console.log(`HieriesChat CLI ${version(installDir)}`);
  console.log(c.grey(`Installed in ${installDir}\n`));
  const r = await performUpdate(installDir, { onStep: (m) => console.log(m) });
  for (const w of r.warnings) console.log(c.light(w));
  if (!r.ok) {
    if (r.code === 'unsupported') {
      console.log(c.light('Self-update needs one of these:'));
      console.log('  • Keep the install folder in git (git init, then push it to a remote such as GitHub). "h-chat update" will then pull new commits.');
      console.log('  • Or publish the package to npm (name from package.json); "h-chat update" will then install the newest version.');
    } else console.log(c.red(r.error));
    return 1;
  }
  console.log(c.green(r.changed ? `Updated ${r.from} → ${r.to}.` : `You already have the latest version (${r.from}).`));
  return 0;
}

// ── Update notices in the interactive UI ────────────────────────────────────
/** The commit the install folder is on, read straight from .git (no process spawn). Null if not a git checkout. */
export function installedRevision(installDir) {
  try {
    const git = path.join(installDir, '.git');
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head;
    const ref = head.slice(5);
    try { return fs.readFileSync(path.join(git, ref), 'utf8').trim(); } catch { /* packed */ }
    const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8');
    return packed.split('\n').find((l) => l.endsWith(' ' + ref))?.split(' ')[0] ?? null;
  } catch { return null; }
}

/** What is installed right now: version and commit. Compare two of these to see if it changed. */
export function installedState(installDir) {
  return { version: version(installDir), revision: installedRevision(installDir) };
}

/** True when HieriesChat on disk is no longer what this process started from ("restart to update"). */
export function changedSince(installDir, start) {
  const now = installedState(installDir);
  return now.version !== start.version || (start.revision != null && now.revision !== start.revision);
}

const runAsync = (cmd, cwd, ms) => new Promise((resolve) => {
  const child = spawn(cmd, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let outText = '';
  const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(null); }, ms);
  child.stdout.on('data', (d) => { outText += d; });
  child.on('error', () => { clearTimeout(timer); resolve(null); });
  child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? outText.trim() : null); });
});

/**
 * Look for a newer version in the background, at most every 12 hours (the answer is cached in cacheFile).
 * Resolves to true when an update is available, false when not, null when it could not tell.
 * Never throws; network or git failures just give null.
 */
export async function checkForUpdate(installDir, cacheFile, { maxAgeMs = 12 * 3600_000 } = {}) {
  const start = installedState(installDir);
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (Date.now() - cached.at < maxAgeMs && cached.version === start.version && cached.revision === start.revision) return cached.available;
  } catch { /* no cache yet */ }
  let available = null;
  if (fs.existsSync(path.join(installDir, '.git'))) {
    if ((await runAsync('git fetch --quiet', installDir, 15_000)) !== null) {
      const behind = await runAsync('git rev-list --count HEAD..@{u}', installDir, 5_000);
      if (behind !== null) available = Number(behind) > 0;
    }
  } else {
    const latest = await runAsync(`npm view ${pkg(installDir).name || 'hierieschat-cli'} version`, NPM_CWD, 15_000);
    if (latest) available = newer(latest, start.version);
  }
  if (available !== null) {
    try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify({ at: Date.now(), ...start, available })); } catch { /* cache is optional */ }
  }
  return available;
}
