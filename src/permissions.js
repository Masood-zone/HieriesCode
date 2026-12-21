// Permission modes: how much HieriesChat may do without asking.
//   auto       reads, project file edits, web access and safe commands run on their own;
//              risky or unknown commands ask first (the default)
//   manual     every action asks first, reads included (todo lists and skills never ask)
//   plan       read-only: the model explores and writes a plan; nothing changes until you approve it
//   ultracode  nothing asks and the guards are off: any path on disk, .env files included
import path from 'node:path';

export const MODES = ['auto', 'manual', 'plan', 'ultracode'];
/** The modes Shift+Tab cycles through (UltraCode is only reachable on purpose, with /mode or --mode). */
export const CYCLE = ['auto', 'manual', 'plan'];
export const DEFAULT_MODE = 'auto';

export const MODE_INFO = {
  auto: 'safe actions run on their own; risky commands ask first',
  manual: 'every action asks first, reads included',
  plan: 'read-only: explore and write a plan; nothing changes until you approve it',
  ultracode: 'nothing asks; any path, .env files and risky commands allowed',
};

const ALIASES = {
  auto: 'auto', default: 'auto', normal: 'auto',
  manual: 'manual', ask: 'manual', strict: 'manual',
  plan: 'plan', planning: 'plan', planmode: 'plan', readonly: 'plan',
  ultracode: 'ultracode', ultra: 'ultracode', yolo: 'ultracode', bypass: 'ultracode', bypasspermissions: 'ultracode',
};

/** "UltraCode", "ultra", "yolo" → "ultracode". Returns null for an unknown name. */
export function normalizeMode(name) {
  if (name == null || name === '') return null;
  return ALIASES[String(name).toLowerCase().replace(/[\s_-]+/g, '')] ?? null;
}

/** The next mode for Shift+Tab: Auto → Manual → Plan → Auto. From UltraCode it goes back to Auto. */
export const nextMode = (mode) => CYCLE[(CYCLE.indexOf(mode) + 1) % CYCLE.length];

/** Tools that read only (they never asked before modes existed). */
export const READ_TOOLS = new Set(['read_file', 'list_dir', 'search', 'web_search', 'render_page']);
/** Tools with no effect outside the conversation: never ask, in any mode. */
const FREE_TOOLS = new Set(['todo_write', 'use_skill', 'ask_user', 'exit_plan_mode', 'task', 'send_cavalry', 'send_infantry']);
export const WRITE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'move_file']);

/**
 * Plan mode: why this call may not run, or null if it may. Writes are refused, and so are
 * commands that are not on the strict read-only list.
 */
export function planModeBlock(tool, args = {}) {
  if (WRITE_TOOLS.has(tool)) {
    return 'Plan mode is on, so files cannot be changed yet. Keep exploring with read-only tools, then present your plan with exit_plan_mode. ' +
      'The user will switch modes when they approve it.';
  }
  if (tool === 'send_cavalry' || (tool === 'send_infantry' && args.access === 'write')) {
    return 'Plan mode is on, so no one may change files yet: send only read-only Infantry scouts (access "read") while planning, then present your plan with exit_plan_mode.';
  }
  if (tool === 'run_command' && !isReadOnlyCommand(args.command)) {
    return 'Plan mode is on, so only read-only commands run (git status/diff/log, ls, cat, grep, Get-ChildItem…). ' +
      'Do not try to change anything; describe this step in your plan and present it with exit_plan_mode.';
  }
  return null;
}

/** 'allow' or 'ask' for one tool call in the given mode. */
export function decide(mode, tool, args = {}, cwd = process.cwd()) {
  if (FREE_TOOLS.has(tool)) return 'allow';
  if (mode === 'ultracode') return 'allow';
  if (mode === 'manual') return 'ask';
  if (mode === 'plan') {
    // Writes and other commands never get here: runTool refuses them first (planModeBlock).
    if (READ_TOOLS.has(tool) || tool === 'web_fetch') return 'allow';
    if (tool === 'run_command') return isReadOnlyCommand(args.command) ? 'allow' : 'ask';
    return 'ask';
  }
  // auto: path checks in the tools already keep reads and writes inside the project.
  if (READ_TOOLS.has(tool) || WRITE_TOOLS.has(tool) || tool === 'web_fetch') return 'allow';
  if (tool === 'run_command') return classifyCommand(args.command, cwd) === 'safe' ? 'allow' : 'ask';
  return 'ask';
}

// ── Command classifier ──────────────────────────────────────────────────────
// A command is safe only if every part of it (split on && || ; | and newlines) starts with a
// known program used in a known way, and no risky pattern appears anywhere. Anything else asks.

/** Programs that are safe with any arguments (risky patterns are still checked). */
const SAFE_ANY = new Set([
  'ls', 'dir', 'cat', 'type', 'echo', 'printf', 'pwd', 'cd', 'pushd', 'popd', 'head', 'tail', 'wc', 'grep', 'rg', 'find',
  'tree', 'which', 'where', 'whoami', 'date', 'sort', 'uniq', 'diff', 'file', 'stat', 'du', 'df', 'env', 'printenv',
  'true', 'false', 'test', 'mkdir', 'touch', 'cls', 'clear', 'jq', 'less', 'more',
  'node', 'deno', 'bun', 'python', 'python3', 'py', 'pytest', 'ruby', 'php', 'java', 'javac',
  'tsc', 'tsx', 'eslint', 'prettier', 'vitest', 'jest', 'mocha', 'biome', 'ruff', 'black', 'mypy', 'flake8',
  // PowerShell
  'select-string', 'test-path', 'write-output', 'write-host', 'set-location', 'push-location', 'pop-location',
  'measure-object', 'select-object', 'where-object', 'foreach-object', 'format-table', 'format-list', 'sort-object',
  'group-object', 'out-string', 'convertfrom-json', 'convertto-json', 'resolve-path', 'split-path', 'join-path', 'new-item',
]);

/** Programs that are safe only with these sub-commands. */
const SAFE_SUB = {
  git: ['status', 'diff', 'log', 'show', 'branch', 'add', 'commit', 'fetch', 'pull', 'stash', 'rev-parse', 'remote', 'ls-files',
    'blame', 'tag', 'checkout', 'switch', 'init', 'config', 'describe', 'shortlog', 'grep', 'merge-base', 'restore'],
  npm: ['test', 't', 'run', 'run-script', 'start', 'install', 'i', 'ci', 'ls', 'list', 'outdated', 'view', 'info', 'why', 'audit', 'init', 'version', '--version', '-v'],
  pnpm: ['test', 't', 'run', 'start', 'install', 'i', 'add', 'ls', 'list', 'outdated', 'why', 'audit', 'build', 'dev', 'lint', 'exec', '--version', '-v'],
  yarn: ['test', 'run', 'start', 'install', 'add', 'list', 'outdated', 'why', 'audit', 'build', 'dev', 'lint', '--version', '-v'],
  npx: ['tsc', 'tsx', 'eslint', 'prettier', 'vitest', 'jest', 'playwright', 'ts-node', 'biome', 'next', 'vite', 'prisma', 'drizzle-kit', 'turbo'],
  go: ['build', 'test', 'vet', 'fmt', 'run', 'mod', 'version', 'env', 'list'],
  cargo: ['build', 'test', 'check', 'fmt', 'clippy', 'run', 'doc', 'tree', '--version'],
  dotnet: ['build', 'test', 'run', 'restore', '--version', '--info'],
  pip: ['list', 'show', 'freeze', '--version'],
  docker: ['ps', 'images', 'logs', 'inspect', 'version', 'info', 'build'],
};

const RISKY = [
  /\brm\s+(-\w*[rf]|--recursive|--force|--no-preserve-root)/i,
  /\bremove-item\b[^|;&]*-(recurse|force)/i, /\b(rd|rmdir)\b[^|;&]*\/s/i, /\bdel\b[^|;&]*\/[sqf]/i,
  /\bgit\s+(push|reset\s+--hard|clean|rebase|filter-branch|filter-repo|update-ref|reflog\s+expire|gc\s+--prune)/i,
  /\bgit\s+checkout\s+(--\s|\.\s*$|-f\b)/i, /\bgit\s+branch\s+(-d|-D|--delete)/i, /\bgit\s+stash\s+(drop|clear)/i,
  /\b(npm|pnpm|yarn|bun)\s+(publish|unpublish|deprecate|owner|token|login|adduser)/i, /\b(npm|pnpm|yarn|bun)\b[^|;&]*\s(-g|--global)\b/i,
  /\b(rmSync|rmdirSync|unlinkSync|rimraf|rmtree|os\.remove|os\.unlink|shutil\.move)\b/,
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?|node|pwsh|powershell)\b/i,
  /\b(iex|invoke-expression)\b/i, /\b(sudo|doas|runas)\b/i, /(^|\s)su\s/i,
  /\b(chmod|chown|chgrp|icacls|takeown|attrib)\b/i,
  /\b(stop-process|kill|killall|pkill|taskkill)\b/i, /\b(shutdown|reboot|halt|poweroff|restart-computer|stop-computer)\b/i,
  /\bformat(-volume)?\s+[a-z]:/i, /\bmkfs/i, /\bdd\s+if=/i, /\bdiskpart\b/i,
  /\breg\s+(add|delete|import)\b/i, /\b(set|new|remove)-itemproperty\b/i, /\bhk(lm|cu|cr|u):/i, /\bset-executionpolicy\b/i,
  /\bdocker\s+(rm|rmi|kill|system\s+prune|volume\s+(rm|prune)|image\s+prune|container\s+prune|network\s+rm)/i,
  /\bkubectl\s+(delete|apply|drain|scale)/i, /\b(terraform|tofu|pulumi)\s+(apply|destroy|up)\b/i, /\bhelm\s+(uninstall|delete|upgrade|install)\b/i,
  /\b(drop|truncate)\s+(table|database|schema)\b/i, /\bdelete\s+from\b/i,
  /\bfind\b[^|;&]*\s-(delete|exec|execdir|ok)\b/i, /\bxargs\b/i,
  /\$\(|`/, // command substitution hides what really runs
  /\b(ssh|scp|rsync|ftp|sftp|nc|ncat|telnet)\b/i,
  /\b(crontab|schtasks|systemctl|launchctl|sc\.exe)\b/i,
];

/**
 * Why a command needs approval, in a few plain words for an approval card ("deletes files").
 * Only a description: decide() and the patterns above make the decision.
 */
const REASONS = [
  [/\brm\s|\bremove-item\b|\b(rd|rmdir)\b|\bdel\b|\b(rmSync|rmdirSync|unlinkSync|rimraf|rmtree|os\.remove|os\.unlink)\b|\bfind\b[^|;&]*\s-delete\b/i, 'deletes files'],
  [/\bgit\s+(push)\b/i, 'pushes to a remote'],
  [/\bgit\s+(reset|clean|rebase|filter-branch|filter-repo|update-ref|reflog|gc|checkout|branch|stash)\b/i, 'can discard git history or changes'],
  [/\b(npm|pnpm|yarn|bun)\s+(publish|unpublish|deprecate|owner|token|login|adduser)/i, 'publishes or changes a package account'],
  [/\s(-g|--global)\b/i, 'installs globally'],
  [/\b(curl|wget)\b[^|]*\|/i, 'runs a downloaded script'],
  [/\b(sudo|doas|runas)\b|(^|\s)su\s/i, 'runs as another user'],
  [/\b(chmod|chown|chgrp|icacls|takeown|attrib)\b/i, 'changes file permissions'],
  [/\b(stop-process|kill|killall|pkill|taskkill|shutdown|reboot|halt|poweroff|restart-computer|stop-computer)\b/i, 'stops processes or the computer'],
  [/\bformat(-volume)?\s+[a-z]:|\bmkfs|\bdd\s+if=|\bdiskpart\b|\breg\s|-itemproperty\b|\bhk(lm|cu|cr|u):|\bset-executionpolicy\b/i, 'changes disks or system settings'],
  [/\b(docker|kubectl|terraform|tofu|pulumi|helm)\b/i, 'changes containers or infrastructure'],
  [/\b(drop|truncate)\s+(table|database|schema)\b|\bdelete\s+from\b/i, 'changes database data'],
  [/\$\(|`|\bxargs\b|\bfind\b[^|;&]*\s-(exec|execdir|ok)\b|\b(iex|invoke-expression)\b/i, 'builds the command it runs on the fly'],
  [/\b(ssh|scp|rsync|ftp|sftp|nc|ncat|telnet)\b/i, 'connects to another machine'],
  [/\b(crontab|schtasks|systemctl|launchctl|sc\.exe)\b/i, 'changes system services or schedules'],
];

export function explainCommand(command, cwd = process.cwd()) {
  const cmd = String(command ?? '').trim();
  if (redirectsOutside(cmd, cwd)) return 'writes outside the project';
  for (const [re, why] of REASONS) if (re.test(cmd)) return why;
  return "isn't on the list of safe commands";
}

/** Strip quotes and the path of a program name: "C:\x\node.exe" → "node". */
const programName = (tok) => path.basename(tok.replace(/^["'&]+|["']+$/g, '')).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');

/** Redirects (> file, >> file) to a place outside the project are risky. */
function redirectsOutside(cmd, cwd) {
  for (const m of cmd.matchAll(/(?:^|[^0-9&])>>?\s*["']?([^\s"'|;&<>]+)/g)) {
    const target = m[1];
    if (/^(\/dev\/null|\$null|nul|&\d)$/i.test(target)) continue;
    const full = path.resolve(cwd, target.replace(/^~(?=$|[\\/])/, process.env.HOME || process.env.USERPROFILE || '~'));
    const rel = path.relative(cwd, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return true;
  }
  return false;
}

/** 'safe' or 'risky'. Unknown commands count as risky so that Auto mode asks. */
export function classifyCommand(command, cwd = process.cwd()) {
  const cmd = String(command ?? '').trim();
  if (!cmd) return 'risky';
  if (RISKY.some((re) => re.test(cmd))) return 'risky';
  if (redirectsOutside(cmd, cwd)) return 'risky';
  const parts = cmd.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const tokens = part.split(/\s+/).filter((t) => !/^\w+=/.test(t)); // skip FOO=bar prefixes
    if (tokens[0] === '&') tokens.shift(); // PowerShell call operator
    if (!tokens.length) continue;
    const prog = programName(tokens[0]);
    if (SAFE_ANY.has(prog) || /^get-/.test(prog)) continue;
    const subs = SAFE_SUB[prog];
    if (!subs) return 'risky';
    const sub = (tokens.slice(1).find((t) => !/^-/.test(t) || subs.includes(t.toLowerCase())) ?? '').toLowerCase();
    if (!subs.includes(sub)) return 'risky';
  }
  return 'safe';
}

// ── Read-only commands (plan mode) ──────────────────────────────────────────
// Stricter than the safe list: no installs, builds, scripts, mkdir or redirects into files.

const READONLY_ANY = new Set([
  'ls', 'dir', 'cat', 'type', 'echo', 'printf', 'pwd', 'cd', 'pushd', 'popd', 'head', 'tail', 'wc', 'grep', 'rg', 'find',
  'tree', 'which', 'where', 'whoami', 'date', 'sort', 'uniq', 'diff', 'file', 'stat', 'du', 'df', 'true', 'false', 'test', 'jq',
  'select-string', 'test-path', 'write-output', 'set-location', 'push-location', 'pop-location', 'measure-object', 'select-object',
  'where-object', 'sort-object', 'group-object', 'format-table', 'format-list', 'out-string', 'convertfrom-json', 'convertto-json',
  'resolve-path', 'split-path', 'join-path',
]);
const READONLY_SUB = {
  git: ['status', 'diff', 'log', 'show', 'ls-files', 'blame', 'rev-parse', 'describe', 'shortlog', 'grep', 'merge-base', 'ls-tree', 'cat-file'],
  npm: ['ls', 'list', 'outdated', 'view', 'info', 'why', '--version', '-v'],
  pnpm: ['ls', 'list', 'outdated', 'why', '--version', '-v'],
  yarn: ['list', 'outdated', 'why', '--version', '-v'],
  node: ['--version', '-v'], python: ['--version', '-V'], python3: ['--version', '-V'],
  go: ['version', 'env', 'list'], cargo: ['--version', 'tree'], pip: ['list', 'show', 'freeze', '--version'],
};

/** True only for commands that cannot change anything (plan mode). */
export function isReadOnlyCommand(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd) return false;
  if (RISKY.some((re) => re.test(cmd))) return false;
  // Any redirect into a file (2>&1 and redirects to the null device are fine).
  if (/>/.test(cmd.replace(/\d?>\s*(\/dev\/null|\$null|nul)\b/gi, '').replace(/\d?>&\d/g, ''))) return false;
  if (/\b(tee|sed\s+-i|out-file|set-content|add-content|new-item|copy-item|move-item|rename-item)\b/i.test(cmd)) return false;
  for (const part of cmd.split(/&&|\|\||[;|\n]/).map((x) => x.trim()).filter(Boolean)) {
    const tokens = part.split(/\s+/).filter((t) => !/^\w+=/.test(t));
    if (tokens[0] === '&') tokens.shift();
    if (!tokens.length) continue;
    const prog = programName(tokens[0]);
    if (READONLY_ANY.has(prog) || /^get-/.test(prog)) continue;
    const subs = READONLY_SUB[prog];
    if (!subs) return false;
    const sub = (tokens.slice(1).find((t) => !/^-/.test(t) || subs.includes(t.toLowerCase())) ?? '').toLowerCase();
    if (!subs.includes(sub)) return false;
  }
  return true;
}
