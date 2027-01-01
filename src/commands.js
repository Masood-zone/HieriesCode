// Custom slash commands: Markdown prompt files.
//   ~/.hierieschat/commands/<name>.md       your commands, in every project
//   <project>/.hierieschat/commands/<name>.md  project commands (win over yours)
//   <install>/commands                      commands bundled with HieriesChat (lowest priority)
//   <project>/.claude/commands, ~/.claude/commands  Claude-style commands, for compatibility
//                                   (turn off with "commands": { "readClaudeDirs": false })
// Sub-folders give namespaced names: commands/git/commit.md → /git:commit
//
// Optional frontmatter:
//   ---
//   description: Review a file for bugs
//   ---
// In the body, $ARGUMENTS is everything typed after the command; $1 … $9 are single words.
// If the body has no placeholders, the arguments are appended at the end.
// Claude-style !`command` lines are run (10s timeout, output capped) and replaced with their
// output, so command files installed for Claude Code work as-is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME, projectDir } from './config.js';
import { commandEnv } from './auth.js';

/** Commands that ship with HieriesChat: <install>/commands. Lowest priority: yours and the project's win. */
export const BUNDLED_COMMANDS = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'commands');

export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    // YAML block scalars ("|", ">", ">-" …) and plain values that continue on indented lines.
    const block = /^[|>][+-]?$/.test(value);
    const more = [];
    while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) more.push(lines[++i].trim());
    if (block) value = more.join(kv[2].trim()[0] === '|' ? '\n' : ' ');
    else if (more.length) value = [value, ...more].join(' ');
    meta[kv[1]] = value.trim().replace(/^["']|["']$/g, '');
  }
  return { meta, body: text.slice(m[0].length) };
}

function scan(dir, scope, map, prefix = '') {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) scan(full, scope, map, `${prefix}${e.name}:`);
    else if (e.isFile() && e.name.endsWith('.md')) {
      const name = (prefix + e.name.slice(0, -3)).toLowerCase();
      try {
        const { meta, body } = parseFrontmatter(fs.readFileSync(full, 'utf8'));
        map.set(name, { name, description: meta.description || body.trim().split('\n')[0].slice(0, 80), body, file: full, scope });
      } catch { /* unreadable */ }
    }
  }
}

/** Map of command name → { name, description, body, file, scope }. */
export function loadCustomCommands(cwd, settings = {}) {
  const map = new Map();
  // Later scans win: bundled commands first, then Claude-style folders, then your own (which win over them).
  scan(BUNDLED_COMMANDS, 'bundled', map);
  if (settings.commands?.readClaudeDirs !== false) {
    scan(path.join(os.homedir(), '.claude', 'commands'), '.claude (user)', map);
    scan(path.join(cwd, '.claude', 'commands'), '.claude (project)', map);
  }
  scan(path.join(HOME, 'commands'), 'user', map);
  scan(path.join(projectDir(cwd), 'commands'), 'project', map);
  return map;
}

export function expandCommand(cmd, args = '', cwd = process.cwd()) {
  const words = args.trim() ? args.trim().split(/\s+/) : [];
  let used = false;
  let text = cmd.body.replace(/\$ARGUMENTS|\$([1-9])/g, (_m, n) => { used = true; return n ? words[n - 1] ?? '' : args.trim(); });
  // !`command` → the command's output (like Claude Code's dynamic context).
  text = text.replace(/!`([^`]+)`/g, (_m, command) => {
    try {
      const out = execSync(command, { cwd, timeout: 10_000, windowsHide: true, env: commandEnv() }).toString();
      return out.trim().slice(0, 4000) || '(no output)';
    } catch (e) {
      return `(command failed: ${String(e.message).slice(0, 120)})`;
    }
  });
  if (!used && args.trim()) text = text.trimEnd() + '\n\n' + args.trim();
  return text.trim();
}
