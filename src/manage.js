// Create / read / update / delete for the things Settings manages besides skills:
//   commands  Markdown prompt files   ~/.hierieschat/commands, <project>/.hierieschat/commands
//   mcp       MCP servers             ~/.hierieschat/mcp.json, <project>/.mcp.json
//   hooks     shell hooks             "hooks" in ~/.hierieschat/settings.json, <project>/.hierieschat/settings.json
// Only the two scopes "user" and "project" are written. Claude-style files (.claude/…) are listed
// read-only. Every function throws ManageError (with an HTTP status) for input the caller can fix.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME, USER_SETTINGS, projectDir } from './config.js';
import { bundledMcpConfigs, bundledOff } from './mcp.js';
import { loadCustomCommands, parseFrontmatter } from './commands.js';
import { HOOK_EVENTS } from './hooks.js';

export class ManageError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const EDITABLE_SCOPES = ['user', 'project'];
const MASK = '••••';

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}
function scopeOf(v) {
  const scope = v === undefined || v === null || v === '' ? 'user' : String(v);
  if (!EDITABLE_SCOPES.includes(scope)) throw new ManageError(400, 'Scope must be "user" or "project".');
  return scope;
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ── Commands ───────────────────────────────────────────────────────────────
const COMMAND_NAME = /^[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._-]*)*$/;

const commandsRoot = (scope, cwd) => (scope === 'project' ? path.join(projectDir(cwd), 'commands') : path.join(HOME, 'commands'));
const commandFile = (scope, cwd, name) => path.join(commandsRoot(scope, cwd), ...name.split(':')) + '.md';

function checkCommandName(raw) {
  const name = String(raw ?? '').trim().toLowerCase().replace(/^\//, '');
  if (!COMMAND_NAME.test(name)) throw new ManageError(400, 'A command name uses letters, numbers, dots, dashes and underscores (a colon makes a folder, like git:commit), and starts with a letter or number.');
  return name;
}

export function listCommands(cwd, settings = {}) {
  const row = (c) => ({ name: c.name, description: c.description, scope: c.scope, editable: EDITABLE_SCOPES.includes(c.scope), file: c.file });
  return [...loadCustomCommands(cwd, settings).values()].map(row).sort((a, b) => a.name.localeCompare(b.name));
}

export function getCommand(cwd, settings, name) {
  const cmd = loadCustomCommands(cwd, settings).get(String(name).toLowerCase());
  if (!cmd) throw new ManageError(404, `No command named "${name}".`);
  const { meta, body } = parseFrontmatter(fs.readFileSync(cmd.file, 'utf8'));
  return { name: cmd.name, description: meta.description ?? '', body: body.replace(/^\n+/, ''), scope: cmd.scope, editable: EDITABLE_SCOPES.includes(cmd.scope), file: cmd.file };
}

function writeCommand(file, description, body) {
  const desc = String(description ?? '').replace(/\r?\n+/g, ' ').trim();
  if (typeof body !== 'string' || !body.trim()) throw new ManageError(400, 'A command needs a prompt (the body).');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${desc ? `---\ndescription: ${desc}\n---\n\n` : ''}${body.replace(/^\n+/, '').trimEnd()}\n`);
}

export function createCommand(cwd, { name, description, body, scope }) {
  const n = checkCommandName(name);
  const s = scopeOf(scope);
  const file = commandFile(s, cwd, n);
  if (fs.existsSync(file)) throw new ManageError(409, `A ${s} command named "${n}" already exists.`);
  writeCommand(file, description, body);
  return { name: n, scope: s, file };
}

export function updateCommand(cwd, settings, name, { description, body }) {
  const cmd = loadCustomCommands(cwd, settings).get(String(name).toLowerCase());
  if (!cmd) throw new ManageError(404, `No command named "${name}".`);
  if (!EDITABLE_SCOPES.includes(cmd.scope)) throw new ManageError(403, "Commands from .claude folders can't be edited here.");
  writeCommand(cmd.file, description, body);
  return { name: cmd.name, scope: cmd.scope, file: cmd.file };
}

export function deleteCommand(cwd, settings, name) {
  const cmd = loadCustomCommands(cwd, settings).get(String(name).toLowerCase());
  if (!cmd) throw new ManageError(404, `No command named "${name}".`);
  if (!EDITABLE_SCOPES.includes(cmd.scope)) throw new ManageError(403, "Commands from .claude folders can't be deleted here.");
  fs.rmSync(cmd.file, { force: true });
  // Tidy up the folders a namespaced command (git:commit) leaves behind, never the commands root.
  const root = commandsRoot(cmd.scope, cwd);
  for (let dir = path.dirname(cmd.file); dir !== root && dir.startsWith(root); dir = path.dirname(dir)) {
    try { fs.rmdirSync(dir); } catch { break; } // not empty
  }
}

// ── MCP servers ────────────────────────────────────────────────────────────
const MCP_NAME = /^[A-Za-z0-9_]+$/; // tool names are mcp__<server>__<tool>, so no dashes or dots

const mcpFile = (scope, cwd) => (scope === 'project' ? path.join(cwd, '.mcp.json') : path.join(HOME, 'mcp.json'));
const maskEnv = (env) => Object.fromEntries(Object.entries(env ?? {}).map(([k, v]) => [k, MASK + String(v).slice(-4)]));

/** Every server in both files (a project server hides a user server of the same name). */
export function listMcp(cwd, session, settings = {}) {
  const live = session?._mcp; // Map name → McpServer, once connected
  const out = [];
  const project = new Set(Object.keys(readJson(mcpFile('project', cwd))?.mcpServers ?? {}));
  for (const scope of ['user', 'project']) {
    const servers = readJson(mcpFile(scope, cwd))?.mcpServers;
    if (!isObj(servers)) continue;
    for (const [name, cfg] of Object.entries(servers)) {
      if (!isObj(cfg)) continue;
      const running = live?.get(name);
      out.push({
        name, scope, file: mcpFile(scope, cwd), command: String(cfg.command ?? ''), args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
        env: maskEnv(cfg.env), cwd: cfg.cwd ? String(cfg.cwd) : null,
        overridden: scope === 'user' && project.has(name),
        status: running ? { state: running.state, error: running.error, tools: running.tools.length } : null,
      });
    }
  }
  // The servers that ship with HieriesChat (read-only; a server of the same name above replaces one, and it can be switched off).
  const mine = new Set(out.map((r) => r.name));
  for (const [name, cfg] of bundledMcpConfigs(cwd)) {
    const running = live?.get(name);
    out.push({
      name, scope: 'bundled', file: path.join('<install>', 'mcp.json'), command: cfg.command, args: cfg.args, env: {}, cwd: null,
      overridden: mine.has(name), disabled: bundledOff(name, settings),
      status: running ? { state: running.state, error: running.error, tools: running.tools.length } : null,
    });
  }
  return out;
}

/** Turn a bundled server on or off for you (saved in your settings file). */
export function setBundledMcp(cwd, name, enabled) {
  if (!bundledMcpConfigs(cwd).has(name)) throw new ManageError(404, `No bundled server named "${name}".`);
  const file = USER_SETTINGS;
  const json = readJson(file) ?? {};
  const mcp = isObj(json.mcp) ? json.mcp : {};
  const off = new Set(Array.isArray(mcp.disabled) ? mcp.disabled : []);
  const on = new Set(Array.isArray(mcp.enabled) ? mcp.enabled : []); // only matters for servers that start switched off
  if (enabled) off.delete(name); else off.add(name);
  on.delete(name);
  if (enabled && bundledOff(name)) on.add(name);
  const { enabled: _was, ...rest } = mcp;
  writeJson(file, { ...json, mcp: { ...rest, disabled: [...off], ...(on.size ? { enabled: [...on] } : {}) } });
}

function cleanMcp(cfg, previous = {}) {
  if (!isObj(cfg)) throw new ManageError(400, 'A server needs a command.');
  const command = String(cfg.command ?? '').trim();
  if (!command) throw new ManageError(400, 'A server needs a command, like npx.');
  const args = cfg.args === undefined ? [] : cfg.args;
  if (!Array.isArray(args)) throw new ManageError(400, 'Arguments must be a list.');
  const env = {};
  if (cfg.env !== undefined) {
    if (!isObj(cfg.env)) throw new ManageError(400, 'Environment variables must be NAME: value pairs.');
    for (const [k, v] of Object.entries(cfg.env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new ManageError(400, `"${k}" isn't a valid environment variable name.`);
      // The page only ever saw "••••1234": sending that back means "keep the saved value".
      env[k] = String(v).startsWith(MASK) && previous.env?.[k] !== undefined ? previous.env[k] : String(v);
    }
  }
  const out = { command, args: args.map(String) };
  if (Object.keys(env).length) out.env = env;
  if (cfg.cwd) out.cwd = String(cfg.cwd);
  return out;
}

export function saveMcp(cwd, { name, scope, ...cfg }, { create }) {
  const n = String(name ?? '').trim();
  if (!MCP_NAME.test(n)) throw new ManageError(400, 'A server name uses letters, numbers and underscores.');
  const s = scopeOf(scope);
  const file = mcpFile(s, cwd);
  const json = readJson(file) ?? {};
  const servers = isObj(json.mcpServers) ? json.mcpServers : {};
  const exists = Object.prototype.hasOwnProperty.call(servers, n);
  if (create && exists) throw new ManageError(409, `A ${s} server named "${n}" already exists.`);
  if (!create && !exists) throw new ManageError(404, `No ${s} server named "${n}".`);
  servers[n] = cleanMcp(cfg, servers[n]);
  writeJson(file, { ...json, mcpServers: servers });
  return { name: n, scope: s, file };
}

export function deleteMcp(cwd, scope, name) {
  const s = scopeOf(scope);
  const file = mcpFile(s, cwd);
  const json = readJson(file);
  if (!isObj(json?.mcpServers) || !Object.prototype.hasOwnProperty.call(json.mcpServers, name)) throw new ManageError(404, `No ${s} server named "${name}".`);
  delete json.mcpServers[name];
  writeJson(file, json);
}

// ── Hooks ──────────────────────────────────────────────────────────────────
const settingsFile = (scope, cwd) => (scope === 'project' ? path.join(projectDir(cwd), 'settings.json') : USER_SETTINGS);

/** All files hooks can come from, in the order loadSettings reads them (later ones run later). */
function hookSources(cwd) {
  return [
    { scope: '.claude (user)', file: path.join(os.homedir(), '.claude', 'settings.json') },
    { scope: '.claude (project)', file: path.join(cwd, '.claude', 'settings.json') },
    { scope: '.claude (project, local)', file: path.join(cwd, '.claude', 'settings.local.json') },
    { scope: 'user', file: USER_SETTINGS },
    { scope: 'project', file: path.join(projectDir(cwd), 'settings.json') },
    { scope: 'project (local)', file: path.join(projectDir(cwd), 'settings.local.json') },
  ];
}

/** Every hook, one row each. id = scope:event:index (the position in that file's list for the event). */
export function listHooks(cwd) {
  const out = [];
  for (const { scope, file } of hookSources(cwd)) {
    const hooks = readJson(file)?.hooks;
    if (!isObj(hooks)) continue;
    for (const [event, defs] of Object.entries(hooks)) {
      if (!Array.isArray(defs)) continue;
      defs.forEach((def, index) => {
        if (!isObj(def)) return;
        // Claude-style { hooks: [{ type: "command", command }] } entries run each command in turn.
        const nested = Array.isArray(def.hooks);
        const commands = nested ? def.hooks.map((h) => h?.command).filter(Boolean) : [def.command].filter(Boolean);
        const where = EDITABLE_SCOPES.includes(scope);
        out.push({
          id: `${scope}:${event}:${index}`, event, matcher: def.matcher ? String(def.matcher) : '', command: commands.join('\n'), timeout: def.timeout ?? null,
          scope, file, known: HOOK_EVENTS.includes(event), editable: where && !nested, deletable: where,
        });
      });
    }
  }
  return out;
}

function checkHook({ event, matcher, command, timeout }) {
  if (!HOOK_EVENTS.includes(event)) throw new ManageError(400, `Unknown event "${event}". Use one of: ${HOOK_EVENTS.join(', ')}.`);
  const cmd = String(command ?? '').trim();
  if (!cmd) throw new ManageError(400, 'A hook needs a command to run.');
  const def = { command: cmd };
  if (matcher && String(matcher).trim() && String(matcher).trim() !== '*') {
    try { new RegExp(`^(?:${matcher})$`, 'i'); } catch { throw new ManageError(400, `The matcher isn't a valid pattern: ${matcher}`); }
    def.matcher = String(matcher).trim();
  }
  if (timeout !== undefined && timeout !== null && timeout !== '') {
    const t = Number(timeout);
    if (!Number.isFinite(t) || t <= 0 || t > 3600) throw new ManageError(400, 'Timeout is a number of seconds between 1 and 3600.');
    def.timeout = t;
  }
  return def;
}

export function createHook(cwd, { scope, ...hook }) {
  const s = scopeOf(scope);
  const def = checkHook(hook);
  const file = settingsFile(s, cwd);
  const json = readJson(file) ?? {};
  const hooks = isObj(json.hooks) ? json.hooks : {};
  hooks[hook.event] = [...(Array.isArray(hooks[hook.event]) ? hooks[hook.event] : []), def];
  writeJson(file, { ...json, hooks });
  return { id: `${s}:${hook.event}:${hooks[hook.event].length - 1}`, scope: s, file };
}

function locateHook(cwd, id) {
  const m = /^(user|project):([A-Za-z]+):(\d+)$/.exec(String(id));
  if (!m) throw new ManageError(400, 'Only user and project hooks can be changed here.');
  const [, scope, event, idx] = m;
  const file = settingsFile(scope, cwd);
  const json = readJson(file) ?? {};
  const list = json.hooks?.[event];
  if (!Array.isArray(list) || !isObj(list[Number(idx)])) throw new ManageError(404, 'That hook no longer exists. Refresh the list.');
  return { scope, event, index: Number(idx), file, json, list };
}

export function updateHook(cwd, id, hook) {
  const at = locateHook(cwd, id);
  if (Array.isArray(at.list[at.index].hooks)) throw new ManageError(403, "This hook uses Claude's nested format; edit the file directly, or delete it and add it again here.");
  const def = checkHook({ ...hook, event: at.event }); // the event can't change: delete and add instead
  at.list[at.index] = { ...at.list[at.index], command: def.command, matcher: def.matcher, timeout: def.timeout };
  for (const k of ['matcher', 'timeout']) if (at.list[at.index][k] === undefined) delete at.list[at.index][k];
  writeJson(at.file, at.json);
  return { id, scope: at.scope, file: at.file };
}

export function deleteHook(cwd, id) {
  const at = locateHook(cwd, id);
  at.list.splice(at.index, 1);
  if (!at.list.length) delete at.json.hooks[at.event];
  if (!Object.keys(at.json.hooks).length) delete at.json.hooks;
  writeJson(at.file, at.json);
}
