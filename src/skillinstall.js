// Install skills from claude-code-templates (aitmpl.com) into HieriesChat.
//
//   h-chat skills add "npx claude-code-templates@latest --skill development/senior-backend,…"
//   h-chat skills add development/senior-backend,productivity/humanizer --bundle
//
// The catalog's own installer runs in an empty temp folder (`npx claude-code-templates --skill …
// --yes -d <tmp>`), which writes <tmp>/.claude/skills/<name>/. Each skill folder found there is
// copied into one of:
//   user     ~/.hierieschat/skills            (default: this machine only)
//   project  <project>/.hierieschat/skills    (commit it to share with a project)
//   bundle   <install>/skills                 (ships with HieriesChat itself, for the whole team)
// Only files are copied. Nothing in a skill is run. Skills whose licence forbids copying or
// redistribution are skipped (for the user target, --force installs them anyway).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HOME, projectDir } from './config.js';
import { commandEnv } from './auth.js';
import { BUNDLED_SKILLS } from './skills.js';
import { parseFrontmatter } from './commands.js';

export const LOCK_FILE = 'skills.lock.json';
const VALID = /^[a-z0-9][\w.-]*(\/[\w.-]+)*$/i;

/**
 * Pull the skill list out of whatever was pasted: a full npx command, the comma list after
 * --skill, or names separated by spaces. Returns ['development/senior-backend', …].
 */
export function parseSkillSpec(input) {
  const text = (Array.isArray(input) ? input.join(' ') : String(input ?? '')).replace(/["']/g, ' ');
  const flag = /--skills?(?:=|\s+)(\S+)/.exec(text);
  const raw = flag ? flag[1] : text.split(/\s+/).filter((t) => t && !t.startsWith('-') && t !== 'npx' && !/^claude-code-templates(@|$)/.test(t)).join(',');
  const out = [];
  for (const s of raw.split(/[,\s]+/).map((x) => x.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean)) {
    if (!VALID.test(s)) throw new Error(`"${s}" is not a valid skill path (expected e.g. development/senior-backend).`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** Folder a target name stands for. */
export function targetDir(target = 'user', cwd = process.cwd()) {
  if (target === 'bundle') return BUNDLED_SKILLS;
  if (target === 'project') return path.join(projectDir(cwd), 'skills');
  return path.join(HOME, 'skills');
}

/** Every skill folder (one holding SKILL.md) under root, with its name from the frontmatter. */
export function findSkills(root) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
      const { meta } = parseFrontmatter(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'));
      const name = String(meta.name || path.basename(dir)).toLowerCase().trim().replace(/[^a-z0-9._-]+/g, '-');
      found.push({ name, dir, description: meta.description || '' });
      return;
    }
    if (depth <= 0) return;
    for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules') walk(path.join(dir, e.name), depth - 1);
  };
  walk(root, 4);
  return found;
}

/** Does the skill's licence forbid copying or redistributing it? Returns the reason, or null. */
export function restrictiveLicense(dir) {
  let files;
  try { files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying)(\.\w+)?$/i.test(f)); } catch { return null; }
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    if (/all rights reserved/i.test(text) && /(may not|must not|not permitted|prohibited)[\s\S]{0,400}(distribut|reproduc|cop(y|ies))/i.test(text)) {
      return `its ${f} reserves all rights and forbids copying or redistribution`;
    }
  }
  return null;
}

function readLock(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, LOCK_FILE), 'utf8')); } catch { return { skills: {} }; }
}
function writeLock(dir, lock) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify(lock, null, 2) + '\n');
}

/**
 * Copy skill folders (from findSkills) into dest. Existing skills are skipped unless force.
 * sources: optional { [name]: 'development/senior-backend' } for the lock file.
 * Returns { installed: [name], skipped: [{ name, reason }] }.
 */
export function copySkills(found, dest, { force = false, allowRestricted = false, sources = {} } = {}) {
  const installed = [];
  const skipped = [];
  const lock = readLock(dest);
  lock.skills ??= {};
  for (const s of found) {
    const to = path.join(dest, s.name);
    const restricted = restrictiveLicense(s.dir);
    if (restricted && !allowRestricted) { skipped.push({ name: s.name, reason: `licence: ${restricted}` }); continue; }
    if (fs.existsSync(to) && !force) { skipped.push({ name: s.name, reason: 'already installed (use --force to replace it)' }); continue; }
    fs.rmSync(to, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(s.dir, to, { recursive: true });
    lock.skills[s.name] = { source: sources[s.name] ?? null, from: 'claude-code-templates', installed: new Date().toISOString().slice(0, 10) };
    installed.push(s.name);
  }
  if (installed.length) writeLock(dest, lock);
  return { installed, skipped };
}

/** Run claude-code-templates in an empty temp folder. Resolves to { tmp, output }. */
export function fetchFromTemplates(specs, { log = () => {}, signal } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hieries-skills-'));
  const args = ['-y', 'claude-code-templates@latest', '--skill', specs.join(','), '--yes', '-d', tmp];
  return new Promise((resolve, reject) => {
    // cwd = the empty temp folder, so npx isn't affected by the project's package.json.
    // Every spec matched VALID above, so passing them through a shell (needed for npx.cmd) is safe.
    const child = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', args.map((a) => (/[\s]/.test(a) ? `"${a}"` : a)), {
      cwd: tmp, shell: process.platform === 'win32', windowsHide: true, env: { ...commandEnv(), CI: '1' }, signal,
    });
    let output = '';
    const onData = (d) => {
      output += d;
      for (const l of String(d).split(/\r?\n/)) if (l.trim()) log(l.replace(/\x1b\[[0-9;]*m/g, ''));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { fs.rmSync(tmp, { recursive: true, force: true }); reject(new Error(`Could not run npx: ${e.message}`)); });
    child.on('close', (code) => {
      if (code !== 0 && !findSkills(path.join(tmp, '.claude', 'skills')).length) {
        fs.rmSync(tmp, { recursive: true, force: true });
        reject(new Error(`claude-code-templates exited with code ${code}.\n${output.trim().split('\n').slice(-8).join('\n')}`));
      } else resolve({ tmp, output });
    });
  });
}

/**
 * Download and install skills. input: anything parseSkillSpec accepts.
 * opts: { cwd, target: 'user'|'project'|'bundle', force, log, signal }
 * Returns { dest, requested, installed, skipped, failed: [{ spec, reason }], hint }.
 */
export async function installSkills(input, { cwd = process.cwd(), target = 'user', force = false, log, signal } = {}) {
  const requested = parseSkillSpec(input);
  if (!requested.length) throw new Error('No skills given. Example: h-chat skills add development/senior-backend,productivity/humanizer');
  const dest = targetDir(target, cwd);
  const { tmp, output } = await fetchFromTemplates(requested, { log, signal });
  try {
    const found = findSkills(path.join(tmp, '.claude', 'skills'));
    // Match each folder back to what was asked for (development/senior-backend → senior-backend).
    const sources = {};
    for (const s of found) sources[s.name] = requested.find((r) => r.split('/').pop().toLowerCase() === path.basename(s.dir).toLowerCase()) ?? null;
    const r = copySkills(found, dest, { force, allowRestricted: force && target === 'user', sources });
    const got = new Set(Object.values(sources).filter(Boolean));
    const reasons = {};
    for (const m of output.replace(/\x1b\[[0-9;]*m/g, '').matchAll(/FAIL\s+skill\s+(\S+)\s+(.+)/g)) reasons[m[1]] = m[2].trim();
    const failed = requested.filter((x) => !got.has(x)).map((spec) => ({ spec, reason: reasons[spec] ?? 'not found in the catalog' }));
    const hint = failed.some((f) => /rate limit/i.test(f.reason))
      ? 'GitHub limits anonymous downloads to 60 requests an hour. Wait for the limit to reset (up to an hour), then run the same command again: skills already installed are skipped.'
      : null;
    return { dest, requested, ...r, failed, hint };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Delete an installed skill. Returns the folder removed, or throws. */
export function removeSkill(name, { cwd = process.cwd(), target = 'user' } = {}) {
  const dest = targetDir(target, cwd);
  const n = String(name ?? '').toLowerCase().trim();
  if (!n || /[\\/]|\.\./.test(n)) throw new Error('Give the skill name, e.g. senior-backend.');
  const dir = path.join(dest, n);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) throw new Error(`No skill "${n}" in ${dest}.`);
  fs.rmSync(dir, { recursive: true, force: true });
  const lock = readLock(dest);
  if (lock.skills?.[n]) { delete lock.skills[n]; writeLock(dest, lock); }
  return dir;
}

// ── Other component kinds (commands, hooks, MCPs, agents, settings) ─────────
// The same claude-code-templates catalog installs them with --command/--hook/--mcp/--agent/
// --setting. Each kind lands somewhere different in the temp folder; this copies or merges it
// into the matching HieriesChat location:
//   command  .claude/commands/**.md      → ~/.hierieschat/commands/ or <project>/.hierieschat/commands/
//   agent    .claude/agents/*.md         → ~/.hierieschat/agents/ or <project>/.hierieschat/agents/
//   mcp      .mcp.json                   → merged into ~/.hierieschat/mcp.json or <project>/.mcp.json
//   hook     .claude/settings*.json      → "hooks" merged into the matching settings.json
//   setting  .claude/settings*.json      → merged into the matching settings.json
// Nothing installed this way is run: commands run only when you invoke them, MCP servers only
// when the model calls one of their tools.

export const COMPONENT_KINDS = ['skill', 'command', 'agent', 'mcp', 'hook', 'setting'];
const KIND_FLAG = { skill: '--skill', command: '--command', agent: '--agent', mcp: '--mcp', hook: '--hook', setting: '--setting' };

/** Pull the component kind and list out of an npx line or a bare list. Returns { kind, specs }. */
export function parseComponentSpec(input) {
  const text = (Array.isArray(input) ? input.join(' ') : String(input ?? '')).replace(/["']/g, ' ');
  let kind = 'skill';
  for (const [k, flag] of Object.entries(KIND_FLAG)) {
    const m = new RegExp(`${flag}(?:=|\\s+)(\\S+)`).exec(text);
    if (m) { kind = k; return { kind, specs: parseSpecList(m[1]) }; }
  }
  return { kind, specs: parseSpecList(text.split(/\s+/).filter((t) => t && !t.startsWith('-') && t !== 'npx' && !/^claude-code-templates(@|$)/.test(t)).join(',')) };
}

function parseSpecList(raw) {
  const out = [];
  for (const s of String(raw).split(/[,\s]+/).map((x) => x.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean)) {
    if (!VALID.test(s)) throw new Error(`"${s}" is not a valid component path (expected e.g. git-workflow/commit).`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** Run claude-code-templates for any kind. Same as fetchFromTemplates but with the kind's flag. */
export function fetchComponent(kind, specs, { log = () => {}, signal } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hieries-comp-'));
  const args = ['-y', 'claude-code-templates@latest', KIND_FLAG[kind], specs.join(','), '--yes', '-d', tmp];
  return new Promise((resolve, reject) => {
    const child = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', args.map((a) => (/[\s]/.test(a) ? `"${a}"` : a)), {
      cwd: tmp, shell: process.platform === 'win32', windowsHide: true, env: { ...commandEnv(), CI: '1' }, signal,
    });
    let output = '';
    const onData = (d) => {
      output += d;
      for (const l of String(d).split(/\r?\n/)) if (l.trim()) log(l.replace(/\x1b\[[0-9;]*m/g, ''));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { fs.rmSync(tmp, { recursive: true, force: true }); reject(new Error(`Could not run npx: ${e.message}`)); });
    child.on('close', (code) => {
      if (code !== 0 && !/^ *ok/m.test(output)) {
        fs.rmSync(tmp, { recursive: true, force: true });
        reject(new Error(`claude-code-templates exited with code ${code}.\n${output.trim().split('\n').slice(-8).join('\n')}`));
      } else resolve({ tmp, output });
    });
  });
}

const mergeJson = (file, patch) => {
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
  const out = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && cur[k] && typeof cur[k] === 'object' && !Array.isArray(cur[k])) out[k] = { ...cur[k], ...v };
    else out[k] = v;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
};

/** Every .md file under root (relative paths). */
function findMdFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(r);
    }
  };
  walk(root, '');
  return out;
}

/**
 * Install commands, agents, MCPs, hooks or settings from the catalog.
 * input: anything parseComponentSpec accepts. opts: { cwd, target: 'user'|'project', force, log, signal }
 * Returns { kind, dest, installed: [name], merged: [file], failed: [{ spec, reason }] }.
 */
export async function installComponent(input, { cwd = process.cwd(), target = 'user', force = false, log, signal } = {}) {
  const { kind, specs } = parseComponentSpec(input);
  if (kind === 'skill') return installSkills(input, { cwd, target, force, log, signal });
  if (!COMPONENT_KINDS.includes(kind)) throw new Error(`Unknown component kind "${kind}". Kinds: ${COMPONENT_KINDS.join(', ')}.`);
  if (!specs.length) throw new Error(`No ${kind}s given. Example: h-chat add "npx claude-code-templates@latest --${KIND_FLAG[kind].slice(2)} git-workflow/commit"`);
  const { tmp } = await fetchComponent(kind, specs, { log, signal });
  try {
    const installed = [];
    const merged = [];
    const failed = [];
    const claudeDir = path.join(tmp, '.claude');
    if (kind === 'command' || kind === 'agent') {
      const sub = kind === 'command' ? 'commands' : 'agents';
      const dest = path.join(target === 'project' ? projectDir(cwd) : HOME, sub);
      const found = findMdFiles(path.join(claudeDir, sub));
      for (const rel of found) {
        const to = path.join(dest, rel);
        if (fs.existsSync(to) && !force) { failed.push({ spec: rel, reason: 'already installed (use --force to replace it)' }); continue; }
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.cpSync(path.join(claudeDir, sub, rel), to);
        installed.push(rel.replace(/\.md$/, ''));
      }
      for (const s of specs) if (!found.some((f) => f.toLowerCase().includes(s.split('/').pop().toLowerCase()))) failed.push({ spec: s, reason: 'not found in the catalog' });
      return { kind, dest, installed, merged, failed };
    }
    if (kind === 'mcp') {
      const cfg = readJsonSafe(path.join(tmp, '.mcp.json'));
      const servers = cfg?.mcpServers;
      if (!servers || !Object.keys(servers).length) return { kind, dest: null, installed, merged, failed: specs.map((spec) => ({ spec, reason: 'no .mcp.json in the download' })) };
      const dest = target === 'project' ? path.join(cwd, '.mcp.json') : path.join(HOME, 'mcp.json');
      mergeJson(dest, { mcpServers: servers });
      return { kind, dest, installed: Object.keys(servers), merged: [dest], failed };
    }
    // hook / setting: merge every .claude/settings*.json found into the matching settings file.
    const dest = target === 'project' ? path.join(projectDir(cwd), 'settings.json') : path.join(HOME, 'settings.json');
    let files = [];
    try { files = fs.readdirSync(claudeDir).filter((f) => /^settings(\.local)?\.json$/.test(f)); } catch { /* none */ }
    if (!files.length) return { kind, dest: null, installed, merged, failed: specs.map((spec) => ({ spec, reason: 'no settings file in the download' })) };
    for (const f of files) {
      const patch = readJsonSafe(path.join(claudeDir, f));
      if (!patch || typeof patch !== 'object') continue;
      mergeJson(dest, patch);
      merged.push(dest);
      installed.push(f);
    }
    return { kind, dest, installed, merged, failed };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function readJsonSafe(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
