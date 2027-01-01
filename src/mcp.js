// MCP (Model Context Protocol) clients: servers configured in
//   <project>/.mcp.json   project servers (commit them)
//   ~/.hierieschat/mcp.json   your servers (later file wins per server name)
//   <install>/mcp.json        servers bundled with HieriesChat (lowest priority; can be turned off in Settings)
// each shaped { "mcpServers": { "<name>": { "command": "npx", "args": [...], "env": {...}, "cwd": "..."? } } }
// are spawned on first use and speak JSON-RPC 2.0 over stdio (newline-delimited JSON).
// Their tools appear to the model as mcp__<server>__<tool>; a server that fails to start or
// answer is marked failed and simply has no tools — it never breaks the agent loop.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME } from './config.js';
import { commandEnv } from './auth.js';

/** Servers that ship with HieriesChat: <install>/mcp.json. Lowest priority: yours and the project's win. */
export const BUNDLED_MCP_FILE = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'mcp.json');

const REQUEST_TIMEOUT = 30_000;
const MAX_STDERR = 20_000;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } }; // strip a BOM (PowerShell writes one)

const parseServer = (cfg) => ({ command: String(cfg.command), args: Array.isArray(cfg.args) ? cfg.args.map(String) : [], env: cfg.env && typeof cfg.env === 'object' ? cfg.env : {}, cwd: cfg.cwd ? String(cfg.cwd) : undefined });

/** What the host adds (the desktop app): its own servers, and bundled ones that start switched off. */
let host = { servers: {}, optIn: new Set() };
export function setHostMcp({ servers = {}, optIn = [] } = {}) { host = { servers, optIn: new Set(optIn) }; }

/** Whether a bundled server is switched off: by the user, or from the start when it is opt-in and they haven't turned it on. */
export function bundledOff(name, settings = {}) {
  const has = (list) => Array.isArray(list) && list.includes(name);
  return has(settings.mcp?.disabled) || (host.optIn.has(name) && !has(settings.mcp?.enabled));
}

/** The bundled servers: name → config. Their folder arguments ("." ) mean the project, so they run in it. */
export function bundledMcpConfigs(cwd) {
  const out = new Map();
  if (process.env.HIERIES_BUNDLED_MCP === '0') return out; // the test suite must never start npx
  for (const [name, cfg] of Object.entries({ ...readJson(BUNDLED_MCP_FILE)?.mcpServers, ...host.servers })) {
    if (cfg && typeof cfg === 'object' && cfg.command) out.set(name, { ...parseServer(cfg), cwd: cwd });
  }
  return out;
}

/**
 * Map of server name → { command, args, env, cwd }. The project file wins per server, then yours,
 * then the bundled servers. Pass `settings` to include the bundled ones (a name in
 * settings.mcp.disabled turns one off); without it only your own files are read.
 */
export function loadMcpConfigs(cwd, settings) {
  const map = new Map();
  if (settings) {
    for (const [name, cfg] of bundledMcpConfigs(cwd)) if (!bundledOff(name, settings)) map.set(name, cfg);
  }
  const files = [path.join(HOME, 'mcp.json'), path.join(cwd, '.mcp.json')];
  for (const f of files) {
    const servers = readJson(f)?.mcpServers;
    if (!servers || typeof servers !== 'object') continue;
    for (const [name, cfg] of Object.entries(servers)) {
      if (!cfg || typeof cfg !== 'object' || !cfg.command) continue;
      map.set(name, parseServer(cfg));
    }
  }
  return map;
}

export const mcpToolName = (server, tool) => `mcp__${String(server).replace(/\W+/g, '_')}__${String(tool).replace(/\W+/g, '_')}`;

/** One running server: the child process, pending requests, and the tool list. */
class McpServer {
  constructor(name, cfg) {
    this.name = name;
    this.cfg = cfg;
    this.state = 'connecting'; // connecting | ready | failed
    this.error = null;
    this.tools = [];
    this.pending = new Map();
    this.seq = 0;
    this.child = null;
    this.buf = '';
  }

  /** Connect and list tools. Resolves to this server (check .state); never rejects. */
  async connect() {
    if (this.state !== 'connecting') return this;
    // Windows: npx/npm and friends are .cmd shims that plain spawn cannot find — try the bare name first, then .cmd.
    const candidates = process.platform === 'win32' && !/\.cmd$/i.test(this.cfg.command) ? [this.cfg.command, this.cfg.command + '.cmd'] : [this.cfg.command];
    let lastError = 'server did not start';
    for (let i = 0; i < candidates.length; i++) {
      try {
        const child = this.spawn(candidates[i]);
        this.attach(child);
        await this.handshake(child);
        return this;
      } catch (e) {
        lastError = e.message;
        if (i < candidates.length - 1 && /ENOENT|not running|exited/i.test(String(e.message))) continue; // try the .cmd shim
        break;
      }
    }
    this.fail(lastError);
    return this;
  }

  attach(child) {
    this.child = child;
    // Each handler only acts for the child it was attached to: a failed first attempt must not
    // tear down the .cmd retry that replaces it.
    child.on('error', (e) => { if (this.child === child) this.fail(e.message); });
    child.on('close', () => { if (this.child === child) this.fail(this.error ?? 'server exited'); });
    child.stderr?.on('data', (d) => { if (this.child === child && this.state === 'connecting' && this.error === null) this.error = d.toString().slice(0, 500); });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d) => { if (this.child === child) this.onData(d); });
  }

  spawn(command) {
    // Node refuses to spawn .bat/.cmd without a shell (spawn EINVAL); quote args that contain spaces.
    const shell = /\.(cmd|bat)$/i.test(command);
    const args = shell ? this.cfg.args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : this.cfg.args;
    return spawn(command, args, { cwd: this.cfg.cwd, shell, windowsHide: true, env: { ...commandEnv(), ...this.cfg.env } });
  }

  async handshake(child) {
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'hierieschat', version: '1.0' },
    });
    child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const { tools } = await this.request('tools/list', {});
    this.tools = Array.isArray(tools) ? tools : [];
    this.state = 'ready';
  }

  fail(msg) {
    if (this.state === 'ready') return; // a late error must not tear down a working server
    this.state = 'failed';
    this.error = String(msg ?? 'failed').slice(0, 500);
    for (const { reject } of this.pending.values()) reject(new Error(this.error));
    this.pending.clear();
    this.kill();
  }

  kill() {
    try { this.child?.kill(); } catch { /* already gone */ }
    this.child = null;
  }

  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // not JSON-RPC (a log line, a banner)
      const p = msg.id !== undefined ? this.pending.get(msg.id) : null;
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message ?? 'server error'));
      else p.resolve(msg.result);
    }
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin?.writable) return reject(new Error('server is not running'));
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${this.name}: ${method} timed out after ${REQUEST_TIMEOUT / 1000}s`)); }, REQUEST_TIMEOUT);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
}

/** Every server ever spawned, so they can all be killed when the process exits. */
const ALL_SERVERS = new Set();

/** The session's servers, connected on first use and cached (session._mcp = Map name → McpServer). */
async function serversOf(session) {
  if (!session?._mcp) {
    const configs = session?.mcp ?? new Map();
    const servers = new Map([...configs].map(([name, cfg]) => [name, new McpServer(name, cfg)]));
    for (const s of servers.values()) ALL_SERVERS.add(s);
    session._mcp = servers;
    await Promise.all([...servers.values()].map((s) => s.connect()));
  }
  return session._mcp;
}

/** OpenAI function-tool schemas for every tool of every working server (cached on the session). */
export async function mcpSchemas(session) {
  const servers = await serversOf(session);
  const out = [];
  for (const s of servers.values()) {
    if (s.state !== 'ready') continue;
    for (const t of s.tools) {
      if (!t?.name) continue;
      out.push({ type: 'function', function: { name: mcpToolName(s.name, t.name), description: t.description ? `${t.description} [MCP server "${s.name}"]` : `MCP tool on server "${s.name}"`, parameters: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} } } });
    }
  }
  return out;
}

/** Call mcp__<server>__<tool>. Returns a string (the tool's text output, or an error). */
export async function mcpCall(session, fullName, args = {}) {
  const servers = await serversOf(session);
  const m = /^mcp__([\w]+)__(.+)$/.exec(String(fullName));
  const server = m ? servers.get(m[1]) : null;
  if (!server) return `Error: no MCP server for "${fullName}".`;
  if (server.state !== 'ready') return `Error: MCP server "${server.name}" failed: ${server.error ?? 'not connected'}.`;
  const tool = m[2];
  try {
    const result = await server.request('tools/call', { name: tool, arguments: args });
    const texts = (result?.content ?? []).filter((c) => c?.type === 'text').map((c) => c.text);
    const text = texts.length ? texts.join('\n') : result?.structuredContent ? JSON.stringify(result.structuredContent) : '(no output)';
    return result?.isError ? `Error: ${text}` : text;
  } catch (e) {
    return `Error: MCP call ${server.name}/${tool} failed: ${e.message}`;
  }
}

/** Kill every server this session spawned. */
export function stopMcp(session) {
  if (!session) return;
  for (const s of session._mcp?.values() ?? []) s.kill();
  session._mcp = null;
}

// Servers are children of this process: make sure they die with it.
process.once('exit', () => { for (const s of ALL_SERVERS) s.kill(); });
