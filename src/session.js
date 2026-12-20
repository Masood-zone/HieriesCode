// A conversation session, shared by the interactive CLI, print mode and the SDK.
import fs from 'node:fs';
import path from 'node:path';
import { systemPrompt, fixDanglingToolCalls, replyLimit } from './agent.js';
import { getProviders, resolveModel, specOf } from './providers.js';
import { DEFAULT_MAX_TOKENS } from './api.js';
import { saveSession, newSessionId } from './sessions.js';
import { loadMemory, memoryPrompt, INIT_PROMPT } from './memory.js';
import { projectSnapshot } from './snapshot.js';
import { loadSkills, skillsPrompt, skillDirs, renderSkill } from './skills.js';
import { loadCustomCommands, expandCommand } from './commands.js';
import { runHooks } from './hooks.js';
import { normalizeMode, DEFAULT_MODE } from './permissions.js';
import { loadAgentTypes } from './agents.js';
import { loadMcpConfigs } from './mcp.js';
import { forcesPrompt, restoreAgents } from './forces.js';

const toSet = (...lists) => new Set(lists.flat().flatMap((x) => String(x ?? '').split(/[,\s]+/)).filter(Boolean));

/**
 * opts: { cwd, settings, model (spec), thinking, maxTurns, appendSystemPrompt,
 *         permissions: { skip, allow: [], deny: [], canUseTool } }
 */
export function createSession({ cwd = process.cwd(), settings = {}, model, thinking, maxTurns, appendSystemPrompt, permissions = {} } = {}) {
  const session = {
    cwd,
    settings,
    providers: getProviders(settings),
    provider: null,
    model: null,
    modelSpec: null,
    thinking: thinking ?? settings.thinking ?? true,
    // Skip extended thinking on small, clear edits (see triage.js); "autoThinking": false turns it off.
    autoThinking: settings.autoThinking !== false,
    effort: settings.effort,
    maxTokens: DEFAULT_MAX_TOKENS,
    maxTurns: maxTurns ?? settings.maxTurns,
    contextWindow: null,
    contextTokens: 0,
    appendSystemPrompt: [settings.appendSystemPrompt, appendSystemPrompt].filter(Boolean).join('\n\n'),
    hookContext: '',
    messages: [],
    todos: [],
    memory: [],
    skills: new Map(),
    commands: new Map(),
    readRoots: [],
    lastIdeKey: null,
    permissions: {
      mode: permissions.skip ? 'ultracode' : normalizeMode(permissions.mode) ?? normalizeMode(settings.permissions?.mode) ?? DEFAULT_MODE,
      allow: toSet(settings.permissions?.allow ?? [], permissions.allow ?? []),
      deny: toSet(settings.permissions?.deny ?? [], permissions.deny ?? []),
      always: new Set(),
      canUseTool: permissions.canUseTool,
    },
    id: null,
    created: null,
  };
  session.persist = () => saveSession(session);
  session.setMode = (mode) => setPermissionMode(session, mode);
  setModel(session, model || process.env.HIERIES_MODEL || settings.model);
  reloadContext(session);
  resetHistory(session);
  return session;
}

/** Switch model. spec: "provider:model", a bare model, or a provider name. Throws if it can't resolve. */
export function setModel(session, spec) {
  const { provider, model } = resolveModel(spec, session.providers, session.settings);
  if (!provider) throw new Error(`Unknown provider in "${spec}". Run "h-chat providers" to see them.`);
  if (!model) throw new Error(`${provider.name} has no default model; choose one with ${provider.id}:<model>.`);
  session.provider = provider;
  session.model = model;
  session.modelSpec = specOf(provider, model);
  session.maxTokens = replyLimit(provider, session.settings);
  session.contextWindow = null;
  session._windowLookedUp = false;
  // The prompt depends a little on the model (reply limit, prompt style): rebuild it if it exists.
  if (session.messages?.[0]?.role === 'system') session.messages[0] = { role: 'system', content: buildSystemPrompt(session) };
  return session;
}

/** Re-read memory files, skills and custom commands from disk. */
export function reloadContext(session) {
  session.memory = loadMemory(session.cwd);
  session.skills = loadSkills(session.cwd, session.settings);
  session.commands = loadCustomCommands(session.cwd, session.settings);
  session.agentTypes = loadAgentTypes(session.cwd, session.settings);
  session.mcp = loadMcpConfigs(session.cwd, session.settings); // servers connect on first use, not here
  session.snapshot = projectSnapshot(session.cwd, session.settings);
  session.readRoots = skillDirs(session.cwd, session.settings).map((d) => d.dir).filter((d) => fs.existsSync(d));
}

/** Prompt style for the current model: settings.promptStyle, else the model's preset, else full. */
export const promptStyleOf = (session) =>
  session.settings?.promptStyle ?? session.provider?.modelOptions?.[session.model]?.promptStyle ?? 'full';

export function buildSystemPrompt(session) {
  let s = systemPrompt(session.cwd, { maxTokens: session.maxTokens, style: promptStyleOf(session) }) +
    (session.snapshot ?? '') + memoryPrompt(session.memory) + skillsPrompt(session.skills) + forcesPrompt(session.agentTypes, 'main');
  if (session.hookContext) s += `\n\n# Session context (from SessionStart hooks)\n${session.hookContext}`;
  if (session.appendSystemPrompt) s += `\n\n${session.appendSystemPrompt}`;
  return s;
}

/** Rebuild the system message in place (after /init, /memory add, new skills…). */
export function refreshSystemPrompt(session) {
  reloadContext(session);
  const sys = { role: 'system', content: buildSystemPrompt(session) };
  if (session.messages[0]?.role === 'system') session.messages[0] = sys;
  else session.messages.unshift(sys);
}

/** Change the permission mode (auto, manual, ultracode or an alias). Returns the mode set; throws if unknown. */
export function setPermissionMode(session, mode) {
  const m = normalizeMode(mode);
  if (!m) throw new Error(`Unknown permission mode "${mode}". Modes: auto, manual, plan, ultracode.`);
  session.permissions.mode = m;
  session.permissions.always?.clear();
  refreshSystemPrompt(session);
  return m;
}

/** Start a fresh conversation (the previous one stays saved on disk). */
export function resetHistory(session) {
  session.messages = [{ role: 'system', content: buildSystemPrompt(session) }];
  session.contextTokens = 0;
  session.modeAnnounced = null;
  session.todos = [];
  session.plan = null;
  session.lastIdeKey = null;
  session.id = newSessionId();
  session.created = new Date().toISOString();
}

/** Load a saved conversation (from sessions.loadSession) into this session. */
export function resumeInto(session, d) {
  session.id = d.id;
  session.created = d.created;
  session.thinking = d.thinking ?? session.thinking;
  if (d.model) {
    try { setModel(session, d.model); } catch { /* keep the current model if the saved one can't resolve */ }
  }
  session.todos = d.todos ?? [];
  if (Array.isArray(d.agents)) restoreAgents(session, d.agents);
  if (d.customTitle) session.customTitle = d.customTitle;
  session.messages = [{ role: 'system', content: buildSystemPrompt(session) }, ...d.messages];
  session.modeAnnounced = null; // say the mode again on the next message
  fixDanglingToolCalls(session.messages); // in case it was closed mid-tool
  session.contextTokens = d.contextTokens || Math.round(JSON.stringify(d.messages).length / 4);
}

/** Run SessionStart hooks; their output goes into the system prompt. Returns warnings to show. */
export async function startSession(session) {
  const r = await runHooks('SessionStart', { model: session.modelSpec }, { settings: session.settings, cwd: session.cwd, sessionId: session.id });
  if (r.context.length) {
    session.hookContext = r.context.join('\n');
    refreshSystemPrompt(session);
  }
  return [...r.warnings, ...(r.blocked ? [`SessionStart hook: ${r.messages.join('; ')}`] : [])];
}

/**
 * Expand a non-built-in slash command: /init, a custom command, /<skill-name>, or /<agent-name>.
 * Returns { text, kind } or null if it isn't one of those.
 */
export function expandSlash(session, input) {
  const m = /^\/([\w:.-]+)\s*([\s\S]*)$/.exec(input.trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  const args = m[2] ?? '';
  if (name === 'init') return { text: INIT_PROMPT + (args ? `\n\nExtra instructions: ${args}` : ''), kind: 'init' };
  const cmd = session.commands.get(name);
  if (cmd) return { text: expandCommand(cmd, args, session.cwd), kind: 'command' };
  const skill = session.skills.get(name);
  if (skill) {
    return {
      text: `Use the "${skill.name}" skill for this task. Its instructions are below; follow them.\n\n${renderSkill(skill, args)}` +
        (args ? '' : '\n\n(No task was given with the skill. Ask the user what they want to do with it.)'),
      kind: 'skill',
    };
  }
  const agent = session.agentTypes?.get(name);
  if (agent && !agent.builtin) {
    const call = agent.rank === 'cavalry'
      ? `send_cavalry with type "${agent.name}"`
      : `send_infantry with type "${agent.name}" and access "${agent.access ?? 'read'}"`;
    return {
      text: args
        ? `Delegate this task to the "${agent.name}" agent: call ${call}, giving it everything it needs (the goal, the relevant paths, and what "done" means; a writing soldier must be given the files it owns).\n\nTask: ${args}`
        : `The user invoked the "${agent.name}" agent without a task. Ask them what they want it to do, then delegate with ${call}.`,
      kind: 'agent',
    };
  }
  return null;
}

// ── @file mentions and editor context ───────────────────────────────────────
const MAX_ATTACH = 200_000;
const isSecret = (p) => { const b = path.basename(p).toLowerCase(); return b === '.env' || b.startsWith('.env.'); };

const MAX_LISTED = 500;

/** A folder named with @dir/: what's directly inside it (folders end in "/"). */
function folderBlock(full, r) {
  let entries;
  try { entries = fs.readdirSync(full, { withFileTypes: true }); } catch { return null; }
  const names = entries.filter((e) => e.name !== '.git').map((e) => e.name + (e.isDirectory() ? '/' : ''))
    .sort((a, b) => (b.endsWith('/') - a.endsWith('/')) || a.localeCompare(b));
  const shown = names.slice(0, MAX_LISTED).join('\n') + (names.length > MAX_LISTED ? `\n… ${names.length - MAX_LISTED} more` : '');
  const p = (r || '.').replace(/\\/g, '/');
  return { block: `<folder path="${p}">\n${shown}\n</folder>`, note: `${p}/ (folder, ${names.length} entries)` };
}

function fileBlock(cwd, rel, from, to) {
  const full = path.resolve(cwd, rel);
  const r = path.relative(cwd, full);
  if (r.startsWith('..') || path.isAbsolute(r) || isSecret(full)) return null;
  let st;
  try { st = fs.statSync(full); } catch { return null; }
  if (st.isDirectory()) return folderBlock(full, r);
  if (!st.isFile() || st.size > MAX_ATTACH) return null;
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
  const a = Math.max(1, from || 1);
  const b = Math.min(lines.length, to || (from ? from : lines.length));
  const body = lines.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(5)}\t${l}`).join('\n');
  const range = from ? ` lines="${a}-${b}"` : '';
  return { block: `<file path="${r.replace(/\\/g, '/')}"${range}>\n${body}\n</file>`, note: `${r}${from ? ` (lines ${a}-${b})` : ''}` };
}

/**
 * Prepare what the user typed for the model: attach files named with @path or @path#L10-20,
 * plus an editor selection passed with --file/--lines. Returns { content, notes }.
 */
export function prepareInput(session, text, { file, lines } = {}) {
  const blocks = [];
  const notes = [];
  const seen = new Set();
  for (const m of text.matchAll(/(^|\s)@([^\s@]+?)(?:#L(\d+)(?:-L?(\d+))?)?(?=[\s,;:!?)]|$)/g)) {
    const key = m[2] + '#' + (m[3] ?? '') + '-' + (m[4] ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    const f = fileBlock(session.cwd, m[2], Number(m[3]) || 0, Number(m[4]) || 0);
    if (f) { blocks.push(f.block); notes.push(`Attached ${f.note}`); }
  }
  if (file) {
    const [a, b] = String(lines ?? '').split('-').map((n) => Number(n) || 0);
    const f = fileBlock(session.cwd, path.relative(session.cwd, path.resolve(session.cwd, file)), a, b || a);
    if (f) { blocks.push(`The user has this selected in their editor:\n${f.block}`); notes.push(`Editor selection: ${f.note}`); }
    else notes.push(`Could not attach ${file} (missing, too large, or outside the project)`);
  }
  return { content: blocks.length ? `${text}\n\n${blocks.join('\n\n')}` : text, notes };
}
