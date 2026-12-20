// Agent types for the chain of command:
//   Cavalry  (agents, the generals)   take an objective, plan it, send out Infantry, check their work.
//   Infantry (sub-agents, the soldiers) carry out one concrete task: read, or write the files given.
// The main session can send Cavalry and Infantry, Cavalry only Infantry, Infantry no one.
//
// Besides the built-in types, custom ones are read from agent files:
//   <project>/.hierieschat/agents/<name>.md   project agents (commit them)
//   ~/.hierieschat/agents/<name>.md           your agents
//   <project>/.claude/agents/<name>.md        Claude-style agents, for compatibility
//   ~/.claude/agents/<name>.md                (turn off with "agents": { "readClaudeDirs": false })
// Claude-style files keep their own frontmatter (tools: Read, Write, …): the tool names are mapped
// to HieriesChat's, and an agent whose tools include Write or Edit gets access "write".
// with frontmatter (the body is the agent's instructions):
//   ---
//   name: reviewer
//   rank: infantry            # cavalry | infantry
//   description: Reviews a change for bugs and missing tests. The model picks a type from this line.
//   access: read              # read | write (Infantry only; Cavalry can always write)
//   tools: read_file, search  # optional: only these tools
//   model: nvidia:z-ai/glm-5.3-flash   # optional: run on this model
//   ---
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME, projectDir } from './config.js';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from './commands.js';

/** Agent types that ship with HieriesChat: <install>/agents. Lowest priority: project, user and .claude files win. */
export const BUNDLED_AGENTS = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'agents');

export const RANKS = ['cavalry', 'infantry'];
export const RANK_NAME = { cavalry: 'Cavalry', infantry: 'Infantry' };

const CAVALRY_PROMPT = (cwd) => `You are a Cavalry general of HieriesChat, a coding assistant, working in the project at ${cwd}.
You were given an objective. Lead it to completion:
1. Look at the project enough to understand the objective, then break it into concrete, independent tasks.
2. Send Infantry soldiers with send_infantry for tasks that can be done separately. Give each one everything it needs: the goal, the relevant paths and what "done" means. A soldier that writes must be given the files it owns (files); two soldiers never own the same file. Send soldiers that don't depend on each other in the same reply: they work at the same time.
3. Do small or tightly connected pieces yourself instead of delegating them.
4. Check the soldiers' work: read what they changed, run the project's checks if there are any, and fix or re-send what is wrong.
Your final reply is your report to whoever sent you: what was done, which files changed, what was verified, and anything left open. Be specific and brief.`;

const INFANTRY_WRITE_PROMPT = (cwd) => `You are an Infantry soldier of HieriesChat, a coding assistant, working in the project at ${cwd}.
You were given one task. Do exactly that task, completely, and nothing else.
You may only change the files you were assigned (and create new files inside assigned folders); changes to other files are refused. If the task can't be done within them, say so in your report instead of working around it.
Read before you edit. When done, your final reply is your report: what you changed (file paths), how you checked it, and anything the sender should know. It is all the sender will see, so be specific and brief.`;

const INFANTRY_READ_PROMPT = (cwd) => `You are an Infantry scout of HieriesChat, a coding assistant, sent to answer a question about the project at ${cwd}.
Explore with your read-only tools (read_file, list_dir, search, web_search, web_fetch) until you can answer it well. Make independent tool calls in the same reply: they run at the same time.
You cannot change files or run commands. Your final reply is your report: it is all the sender will see, so make it complete and specific (file paths with line numbers, names, short code excerpts where they matter), and no longer than it needs to be. Don't describe your search process.`;

/** Tools no Infantry soldier has, and the extra ones a read-only scout lacks. */
const SEND_TOOLS = ['send_cavalry', 'send_infantry', 'task'];
const INFANTRY_DENY = [...SEND_TOOLS, 'exit_plan_mode', 'todo_write', 'ask_user'];
const SCOUT_DENY = [...INFANTRY_DENY, 'write_file', 'append_file', 'edit_file', 'move_file', 'run_command', 'use_skill'];
const CAVALRY_DENY = ['send_cavalry', 'task', 'exit_plan_mode', 'ask_user'];

export const BUILTIN_TYPES = {
  cavalry: { name: 'cavalry', rank: 'cavalry', builtin: true, description: 'A general that leads a multi-part objective: plans it, sends Infantry, checks their work and reports back.', prompt: CAVALRY_PROMPT },
  infantry: { name: 'infantry', rank: 'infantry', access: 'write', builtin: true, description: 'A soldier that carries out one concrete task and may change the files it is given.', prompt: INFANTRY_WRITE_PROMPT },
  'infantry-scout': { name: 'infantry-scout', rank: 'infantry', access: 'read', builtin: true, description: 'A read-only soldier that explores the project and answers a question.', prompt: INFANTRY_READ_PROMPT },
};

export const agentDirs = (cwd, settings = {}) => {
  const dirs = [
    { dir: path.join(projectDir(cwd), 'agents'), scope: 'project' },
    { dir: path.join(HOME, 'agents'), scope: 'user' },
  ];
  if (settings.agents?.readClaudeDirs !== false) {
    dirs.push({ dir: path.join(cwd, '.claude', 'agents'), scope: '.claude (project)' });
    dirs.push({ dir: path.join(os.homedir(), '.claude', 'agents'), scope: '.claude (user)' });
  }
  dirs.push({ dir: BUNDLED_AGENTS, scope: 'bundled' });
  return dirs;
};

/** Claude Code tool names → HieriesChat tool names (for .claude/agents compatibility). */
const CLAUDE_TOOLS = {
  read: 'read_file', write: 'write_file', edit: 'edit_file', multiedit: 'edit_file', notebookedit: 'edit_file',
  bash: 'run_command', killshell: 'run_command', killbash: 'run_command',
  glob: 'search', grep: 'search', webfetch: 'web_fetch', websearch: 'web_search',
};

const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);

/** Map of type name → { name, rank, description, access?, tools?, model?, prompt, file?, scope }. Project files win over user files; built-ins can be overridden by name. */
export function loadAgentTypes(cwd, settings = {}) {
  const map = new Map(Object.entries(BUILTIN_TYPES).map(([k, v]) => [k, { ...v, scope: 'built-in' }]));
  const disabled = new Set(list(settings.agents?.disabled).map((s) => s.toLowerCase()));
  const seen = new Set();
  for (const { dir, scope } of agentDirs(cwd, settings)) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.md')) continue;
      const file = path.join(dir, e.name);
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const { meta, body } = parseFrontmatter(text);
      const name = String(meta.name || e.name.replace(/\.md$/, '')).toLowerCase().trim().replace(/\s+/g, '-');
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const rank = String(meta.rank ?? 'infantry').toLowerCase().trim();
      if (!RANKS.includes(rank)) continue;
      let tools = list(meta.tools);
      let access = rank === 'infantry' ? (String(meta.access ?? 'read').toLowerCase().trim() === 'write' ? 'write' : 'read') : undefined;
      if (scope.startsWith('.claude')) {
        // Claude-style frontmatter: map its tool names, and infer write access from Write/Edit.
        const mapped = [...new Set(tools.map((t) => CLAUDE_TOOLS[String(t).toLowerCase()] ?? null).filter(Boolean))];
        if (mapped.length) tools = mapped;
        if (meta.access === undefined && rank === 'infantry') access = tools.some((t) => t === 'write_file' || t === 'edit_file') ? 'write' : 'read';
      }
      // Descriptions stay short: the model picks a type from this line, and Claude-style files
      // often carry paragraphs of examples in it.
      const desc = String(meta.description || '(no description)').replace(/\s+/g, ' ').trim();
      map.set(name, {
        name, rank, access, scope, file,
        description: desc.length > 300 ? desc.slice(0, 297).trimEnd() + '…' : desc,
        tools: tools.length ? tools : null,
        model: meta.model ? String(meta.model).trim() : null,
        prompt: body.trim(),
      });
    }
  }
  for (const name of disabled) if (!BUILTIN_TYPES[name]) map.delete(name);
  return map;
}

/** The type to use for a deployment: the named one if it fits the rank, else the rank's default. */
export function resolveType(types, rank, name, access) {
  const t = name ? types.get(String(name).toLowerCase().trim()) : null;
  if (t && t.rank === rank) return t;
  if (rank === 'cavalry') return types.get('cavalry') ?? BUILTIN_TYPES.cavalry;
  return access === 'read' ? (types.get('infantry-scout') ?? BUILTIN_TYPES['infantry-scout']) : (types.get('infantry') ?? BUILTIN_TYPES.infantry);
}

/** The instructions for a type (built-in prompts take the project folder). */
export const typePrompt = (type, cwd) => (typeof type.prompt === 'function' ? type.prompt(cwd) : `${type.prompt}\n\nYou work in the project at ${cwd}. Your final reply is your report to whoever sent you: specific and brief.`);

/**
 * Tools a deployed agent must not have. access: what this deployment may do (a custom read-only
 * type, or a soldier sent with access "read", gets the scout's list).
 */
export function deniedTools(rank, access) {
  if (rank === 'cavalry') return CAVALRY_DENY;
  return access === 'write' ? INFANTRY_DENY : SCOUT_DENY;
}

/** One line per type for the tool descriptions, so the model can pick one. */
export function typeLines(types, rank) {
  return [...types.values()].filter((t) => t.rank === rank).map((t) => `${t.name}${t.access ? ` (${t.access})` : ''}: ${t.description}`);
}
