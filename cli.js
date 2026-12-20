#!/usr/bin/env node
// HieriesChat CLI: an interactive coding agent in your terminal, for NVIDIA NIM and other providers.
import readline from 'node:readline/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTurn, abandonTurn, avgTtftMs, avgTokensPerSec } from './src/agent.js';
import { compactHistory } from './src/compact.js';
import { listSessions, loadSession, ago, findSession } from './src/sessions.js';
import { describeCall, resetPermissions, renderTodos } from './src/tools.js';
import { requestsLastMinute, fetchModelInfo, modelsFor, verifyKey, isAbort, effortFields } from './src/api.js';
import { applyCredentials, isDevCheckout, loadCredentials, saveKey, removeKeys, maskKey, loginTarget, askHidden, readPiped, EXTRA_LOGINS, CREDENTIALS_FILE } from './src/auth.js';
import { c, MARK, welcome, tipLine, userEcho, promptBar, promptFooter, planRows, rightAligned, line, out, rule, cols, termCols, width, MarkdownStream, toolHeader, truncate, setTheme, THEMES, currentTheme, modeBadge, modeColor, modeName, Spinner } from './src/ui.js';
import { loadEnv, loadSettings, saveUserSetting, addUserSettingItem, maskSecrets, HOME, USER_SETTINGS, projectDir, warnings } from './src/config.js';
import { createSession, setModel, resetHistory, refreshSystemPrompt, resumeInto, startSession, expandSlash, prepareInput, setPermissionMode } from './src/session.js';
import { createRenderer } from './src/render.js';
import { runPrint, FORMATS } from './src/print.js';
import { selfUpdate, performUpdate, installedState, changedSince, checkForUpdate } from './src/update.js';
import { addMemory, MEMORY_FILE } from './src/memory.js';
import { HOOK_EVENTS } from './src/hooks.js';
import { getProviders, pinnedContextWindow } from './src/providers.js';
import { poolProviders, testKeys } from './src/keys.js';
import { listAgents } from './src/forces.js';
import { prepareDroppedFiles, UPLOADS_DIR } from './src/files.js';
import { queueState } from './src/ratelimit.js';
import { SKILL_TEMPLATE, loadSkills } from './src/skills.js';
import { installSkills, removeSkill, installComponent, parseComponentSpec } from './src/skillinstall.js';
import { attachSuggestions, inputRows } from './src/suggest.js';
import { pastedFiles, fileAttachment, attachedBytes, chipLabel, expandChips, readClipboard, imageMime, supportsVision, PASTE_CHIP_LINES, PASTE_CHIP_CHARS } from './src/attachments.js';
import { listTurns, undoFrom, conflictsFrom } from './src/checkpoint.js';
import { MODES, MODE_INFO, normalizeMode, nextMode } from './src/permissions.js';
import { createSelect } from './src/select.js';
import { createAskQuestions } from './src/askquestions.js';
import { createTypeahead, wrap } from './src/typeahead.js';
import { askAside } from './src/btw.js';
import { createTui } from './src/tui/app.js';
import { PassThrough, Writable } from 'node:stream';

const here = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;

const HELP_TEXT = `HieriesChat CLI ${VERSION}

Usage:
  h-chat web [--port n] [--no-open]   open HieriesCode, the web app, for this folder (local only)
  h-chat login [provider] [--token KEY]  log in: paste your API key (default provider: nvidia)
  h-chat logout [provider]            forget saved keys (all of them if no provider is named)
  h-chat whoami                       show which providers you are logged in to
  h-chat [prompt]                     start an interactive session (optionally with a first prompt)
  h-chat -p "prompt"                  print mode: answer once and exit (good for scripts)
  cat file | h-chat -p "explain"      pipe input; it is added to the prompt
  h-chat -c                           continue the most recent conversation here
  h-chat -r [session-id]              resume a conversation (picker if no ID)
  h-chat sessions                     list saved conversations
  h-chat providers                    show providers and whether their API key is set
  h-chat keys                         show the key pool Cavalry and Infantry share ("keyPool" in settings)
  h-chat keys test <a> <b> [--yes]    check whether two NVIDIA keys have separate rate limits (uses ~42 requests)
  h-chat models [provider] [all] [q]  list a provider's pinned models (all: every model it offers)
  h-chat skills add "<list|npx line>" install skills from claude-code-templates (--bundle, --project, --force)
  h-chat skills list | remove <name>  show or remove installed skills
  h-chat add "<npx line>"             install any catalog component: skill, command, agent, mcp, hook, setting
  h-chat update                       update HieriesChat
  h-chat -v, --version                show the version

Options:
  -m, --model <spec>                  model, e.g. qwen/qwen4-35b-a3b, groq:llama-3.3-70b-versatile, ollama:llama3:8b
  -p, --print                         non-interactive mode
  --output-format text|json|stream-json   print-mode output (default text)
  --include-partial-messages          stream-json: also emit text as it is generated
  --allowedTools "write_file,run_command"   let these tools run without asking
  --disallowedTools "web_fetch"       turn these tools off
  --mode auto|manual|plan|ultracode  permission mode (default auto, or permissions.mode in settings):
                                        auto: safe actions run, risky commands ask · manual: everything asks
                                        plan: read-only, the model writes a plan for you to approve first
                                        ultracode: nothing asks, any path and .env files allowed
  --dangerously-skip-permissions      same as --mode ultracode
  --max-turns <n>                     stop after n model requests in a turn (default: no limit)
  --theme <name>                      ${Object.keys(THEMES).join(', ')}
  --inline                            classic scrollback mode instead of full screen (or "tui": false in settings)
  --no-thinking                       hide/disable the model's reasoning
  --append-system-prompt <text>       add instructions to the system prompt
  --file <path> --lines <a-b>         attach an editor selection to the first prompt (IDE launchers)
  -h, --help                          show this help

Settings: ${USER_SETTINGS} and <project>/.hierieschat/settings.json
A session ID can be shortened to any unique part of it, e.g. its last 6 characters.`;

// ── Command-line flags ──────────────────────────────────────────────────────
const VALUE_FLAGS = {
  '--session': 'session', '--session-id': 'session', '--sessionid': 'session', '--id': 'session', '-s': 'session',
  '-m': 'model', '--model': 'model', '--output-format': 'outputFormat', '--theme': 'theme',
  '--allowedtools': 'allowedTools', '--allowed-tools': 'allowedTools', '--disallowedtools': 'disallowedTools', '--disallowed-tools': 'disallowedTools',
  '--max-turns': 'maxTurns', '--mode': 'mode', '--permission-mode': 'mode', '--file': 'file', '--lines': 'lines', '--append-system-prompt': 'appendSystemPrompt',
  '--token': 'token', '--port': 'port',
};
const COMMANDS = ['web', 'login', 'logout', 'whoami', 'resume', 'sessions', 'list', 'update', 'providers', 'models', 'keys', 'skills', 'add', 'help', 'version'];
const die = (msg) => { console.error(c.red(msg)); process.exit(1); };

const opts = { positional: [] };
const flags = new Set();
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--') { opts.positional.push(...argv.slice(i + 1)); break; }
  const eq = a.startsWith('--') ? a.indexOf('=') : -1;
  const name = (eq > 0 ? a.slice(0, eq) : a).toLowerCase();
  if (VALUE_FLAGS[name]) {
    const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (v === undefined) die(`${name} needs a value.`);
    opts[VALUE_FLAGS[name]] = v;
    continue;
  }
  if (name === '-r' || name === '--resume') {
    flags.add('resume');
    const next = argv[i + 1];
    if (next && /^[\w-]{3,40}$/.test(next) && !COMMANDS.includes(next)) { opts.session = next; i++; }
    continue;
  }
  if (a.startsWith('-') && a.length > 1) { flags.add(name); continue; }
  opts.positional.push(a);
}

const has = (...names) => names.some((n) => flags.has(n));
let cmd = COMMANDS.includes(opts.positional[0]) ? opts.positional.shift() : null;
if (has('-h', '--help') || cmd === 'help') { console.log(HELP_TEXT); process.exit(0); }
if (has('-v', '--version') || cmd === 'version') { console.log(VERSION); process.exit(0); }
if (cmd === 'update') process.exit(await selfUpdate(here));
if (cmd === 'resume') { flags.add('resume'); if (!opts.session && opts.positional[0]) opts.session = opts.positional.shift(); cmd = null; }
const known = new Set(['-p', '--print', '-c', '--continue', 'resume', '--include-partial-messages', '--dangerously-skip-permissions', '--skip-permissions', '--no-thinking', '--thinking', '--verbose', '--inline']);
const SKILL_FLAGS = ['--bundle', '--project', '--user', '--force'];
const WEB_FLAGS = ['--no-open', '--dev'];
const KEYS_FLAGS = ['--yes', '-y'];
// `h-chat add` takes the catalog's own flags (--command, --mcp, …) when the npx line is not quoted as one argument.
const ADD_FLAGS = ['--skill', '--command', '--agent', '--mcp', '--hook', '--setting', '--loop', '--force', '--project', '--user'];
for (const f of flags) if (!known.has(f) && !(cmd === 'skills' && SKILL_FLAGS.includes(f)) && !(cmd === 'web' && WEB_FLAGS.includes(f)) && !(cmd === 'keys' && KEYS_FLAGS.includes(f)) && !(cmd === 'add' && ADD_FLAGS.includes(f))) die(`Unknown option ${f}. Run "h-chat --help" for the list.`);
if (opts.mode && !normalizeMode(opts.mode)) die(`Unknown --mode "${opts.mode}". Modes: ${MODES.join(', ')}`);
if (opts.outputFormat && !FORMATS.includes(opts.outputFormat)) die(`--output-format must be one of: ${FORMATS.join(', ')}`);

const flagContinue = has('-c', '--continue');
const flagResume = flags.has('resume') || opts.session != null;

// ── Config ──────────────────────────────────────────────────────────────────
// The installed package uses only the keys saved by `h-chat login` (and real environment variables).
// A git checkout also reads .env files, for development.
const DEV = isDevCheckout(here);
if (DEV) loadEnv([process.cwd(), here, HOME]);
applyCredentials();
const settings = loadSettings(process.cwd());
const loginHint = (id) => `Run "h-chat login${id && id !== 'nvidia' ? ' ' + id : ''}" and paste your API key.`;

// `h-chat web`: serve HieriesCode on 127.0.0.1 and open it in the browser.
if (cmd === 'web') {
  const { startServer } = await import('./src/server.js');
  const { findRunning, recordRunning, forgetRunning, linkFor } = await import('./src/webrun.js');
  const wanted = opts.port != null ? Number(opts.port) : 4517;
  if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65535) die('--port must be a number from 0 to 65535.');
  const dev = has('--dev');
  // Already running? Open that server on this folder instead of starting a second one.
  // (--port asks for a server of its own, and --dev for one the dev page can reach.)
  const running = opts.port == null && !dev ? await findRunning() : null;
  if (running) {
    const link = linkFor(running, process.cwd());
    console.log(c.bold('HieriesCode') + c.grey(` is already running; opening it for ${process.cwd()}`));
    console.log(`  ${link}`);
    if (!has('--no-open')) await openBrowser(link);
    process.exit(0);
  }
  const origins = dev ? ['http://localhost:5173', 'http://127.0.0.1:5173'] : [];
  const log = (m) => console.error(c.grey(m));
  // Supervisor: this process stays up and runs the server as a child, so an update from the web app
  // can restart it (same port, same link). Skipped for --dev, in tests, or with HIERIES_NO_SUPERVISOR.
  const { superviseWeb, CHILD_ENV, RESTART_CODE } = await import('./src/supervisor.js');
  const isChild = process.env[CHILD_ENV] === '1' && typeof process.send === 'function';
  if (!isChild && !dev && !process.env.HIERIES_NO_SUPERVISOR) {
    const { newToken } = await import('./src/server.js');
    const code = await superviseWeb({
      script: fileURLToPath(import.meta.url), args: process.argv.slice(2), token: newToken(), log: (m) => log(`h-chat web: ${m}`),
      port: opts.port != null ? Number(opts.port) : null,
    });
    process.exit(code);
  }
  const restarted = process.env.HIERIES_WEB_RESTARTED === '1';
  const fixedToken = isChild ? process.env.HIERIES_WEB_TOKEN || undefined : undefined;
  let srv;
  // Under the supervisor, an update asks this process to exit with the restart code once no reply is running.
  const onRestart = isChild ? async () => { forgetRunning(srv.token); await srv.close(); process.exit(RESTART_CODE); } : undefined;
  try { srv = await startServer({ cwd: process.cwd(), port: wanted, origins, log, token: fixedToken, onRestart }); }
  catch (e) {
    if (e.code !== 'EADDRINUSE' || (opts.port != null && !restarted)) die(`Could not start the server: ${e.message}`);
    srv = await startServer({ cwd: process.cwd(), port: 0, origins, log, token: fixedToken, onRestart }); // the usual port is taken: use any free one
  }
  if (isChild) process.send({ type: 'ready', port: srv.port });
  if (restarted) console.error(c.grey('HieriesCode restarted; the open page reconnects on its own.'));
  else {
  console.log(c.bold('HieriesCode') + c.grey(` is running for ${process.cwd()}`));
  console.log(`  ${srv.url}`);
  if (dev) console.log(c.grey(`  dev: run "pnpm --dir web dev" and open http://localhost:5173/#token=${srv.token}&port=${srv.port}`));
  console.log(c.grey('  Only this computer can reach it. Keep the link private: it can run commands here. Ctrl+C stops it.'));
  if (!has('--no-open') && !dev) openBrowser(srv.url);
  }
  if (!dev) recordRunning(srv);
  process.on('exit', () => forgetRunning(srv.token));
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; forgetRunning(srv.token); await srv.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await new Promise(() => {}); // run until stopped
}

/** Open a URL in the default browser; if that fails, the printed link still works. */
function openBrowser(url) {
  const [bin, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]]
    : ['xdg-open', [url]];
  return import('node:child_process').then(({ spawn }) => {
    try { spawn(bin, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* no browser */ }
  });
}

// `h-chat login | logout | whoami`
if (cmd === 'login') {
  const providers = getProviders(settings);
  const target = loginTarget(opts.positional[0] || settings.provider, providers);
  if (!target) {
    const ids = [...Object.values(providers).filter((p) => p.keyEnv && !p.local && !p.auto).map((p) => p.id), ...Object.keys(EXTRA_LOGINS)];
    die(`Can't log in to "${opts.positional[0]}". Choose one of: ${ids.join(', ')} (or nvidia-<name> for an extra NVIDIA key).`);
  }
  let key = opts.token;
  try {
    if (!key && process.stdin.isTTY) {
      if (target.site) console.log(c.grey(`Get a ${target.name} API key at ${target.site}`));
      key = await askHidden(`${target.name} API key: `);
    } else if (!key) key = await readPiped();
  } catch (e) { die(e.message); }
  key = String(key ?? '').trim();
  if (!key) die('An API key is required.');
  if (!EXTRA_LOGINS[target.id]) {
    process.stdout.write(c.grey(`Checking the key with ${target.name}… `));
    try {
      await verifyKey(target, key);
      console.log(c.green('ok'));
    } catch (e) {
      console.log('');
      const status = e.response?.status;
      die(status === 401 || status === 403 ? `${target.name} refused that key (${status}). Check it and try again.`
        : `Could not check the key with ${target.name}: ${e.message}`);
    }
  }
  const file = saveKey(target.keyEnv, key);
  console.log(c.green(`✓ Logged in to ${target.name}`) + c.grey(` with key ${maskKey(key)} (saved to ${file})`));
  process.exit(0);
}

if (cmd === 'logout') {
  const id = opts.positional[0];
  const target = id ? loginTarget(id, getProviders(settings)) : null;
  if (id && !target) die(`Unknown provider "${id}".`);
  const removed = removeKeys(target?.keyEnv);
  console.log(removed.length ? c.green(`✓ Logged out`) + c.grey(` (removed ${removed.join(', ')})`) : c.grey(id ? `You were not logged in to ${target.name}.` : 'You were not logged in.'));
  process.exit(0);
}

if (cmd === 'whoami') {
  const saved = loadCredentials();
  const all = [...Object.values(getProviders(settings)), ...Object.values(EXTRA_LOGINS)];
  const rows = all.filter((p) => p.keyEnv && process.env[p.keyEnv]).map((p) =>
    `  ${c.bold(p.id.padEnd(18))} ${maskKey(process.env[p.keyEnv])}` + c.grey(saved[p.keyEnv] === process.env[p.keyEnv] ? '  · logged in' : '  · from the environment'));
  if (!rows.length) die(`Not logged in. ${loginHint()}`);
  console.log(c.bold('Logged in') + c.grey(` (${CREDENTIALS_FILE})\n`));
  for (const r of rows) console.log(r);
  process.exit(0);
}
if (opts.theme && !setTheme(opts.theme)) die(`Unknown theme "${opts.theme}". Themes: ${Object.keys(THEMES).join(', ')}`);
if (!opts.theme) setTheme(settings.theme || 'dark');

// `h-chat sessions`: print the list and exit (no API key needed).
if (cmd === 'sessions' || cmd === 'list') {
  const all = listSessions(process.cwd());
  if (!all.length) console.log(c.grey('No saved conversations in this folder yet.'));
  else {
    console.log(c.bold('Saved conversations') + c.grey(` in ${process.cwd()}\n`));
    for (const x of all) {
      console.log(`  ${c.accent(x.id)}  ${truncate(x.title, Math.max(20, cols() - 60))}` + c.grey(`  · ${ago(x.updated)} · ${x.messageCount} msgs`));
    }
    console.log(c.grey(`\nContinue one with: `) + c.light(`h-chat resume <id>`) + c.grey(` (the last 6 characters are enough)`));
  }
  process.exit(0);
}

/** Lines describing every provider and whether it can be used. */
function providerLines(providers, currentId) {
  const rows = [];
  for (const p of Object.values(providers)) {
    const status = p.local ? c.grey('local, no key needed') : p.apiKey ? c.green('✓ key set') : c.grey(`✗ h-chat login ${p.id}`);
    const mark = p.id === currentId ? c.accent('● ') : '  ';
    rows.push(`${mark}${c.bold(p.id.padEnd(18))} ${truncate(p.name, 22).padEnd(22)} ${status}` +
      (p.defaultModel ? c.grey(` · default ${p.defaultModel}`) : '') + (p.models?.length ? c.grey(` · ${p.models.length} pinned models`) : ''));
  }
  return rows;
}

if (cmd === 'providers') {
  console.log(c.bold('Providers') + c.grey(' (log in with h-chat login <provider>; extra NVIDIA keys: h-chat login nvidia-<name>)\n'));
  for (const r of providerLines(getProviders(settings))) console.log(r);
  console.log(c.grey(`\nUse one with: h-chat -m <provider>:<model>   ·   list models: h-chat models <provider>`));
  process.exit(0);
}

// `h-chat keys [test a b]`: the key pool Cavalry and Infantry spread their requests over.
if (cmd === 'keys') {
  const providers = getProviders(settings);
  const nvidiaKeys = Object.values(providers).filter((p) => p.type === 'nvidia' && p.apiKey);
  const pool = poolProviders(providers, settings);
  if (opts.positional[0] !== 'test') {
    console.log(c.bold('NVIDIA keys') + c.grey(' (add one with h-chat login nvidia-<name>)\n'));
    if (!nvidiaKeys.length) console.log(c.grey('  none'));
    for (const p of nvidiaKeys) {
      const inPool = pool.some((x) => x.id === p.id);
      console.log(`  ${c.bold(p.id.padEnd(18))} ${maskKey(p.apiKey)}  ${c.grey(`${requestsLastMinute(p)} of ${p.rpm ?? '?'} requests this minute`)}${inPool ? c.green('  · in the pool') : ''}`);
    }
    if (settings.keyPoolShared === true) console.log(c.light('\n  The pool is off: "h-chat keys test" found that these keys share one limit ("keyPoolShared" in settings).'));
    else if (pool.length >= 2) console.log(c.grey(`\n  Cavalry and Infantry spread their requests over ${pool.length} keys; the main session keeps its own.`));
    else console.log(c.grey('\n  No pool. To let Cavalry and Infantry use more keys, list them in .hierieschat/settings.local.json:\n') +
      c.light('    { "keyPool": ["nvidia", "nvidia-work"] }') + c.grey('\n  Then run "h-chat keys test nvidia nvidia-work" to check that they really have separate limits.'));
    process.exit(0);
  }
  const [aId, bId] = opts.positional.slice(1);
  const a = providers[aId];
  const b = providers[bId];
  if (!a || !b || a.type !== 'nvidia' || b.type !== 'nvidia' || !a.apiKey || !b.apiKey) die('Name two NVIDIA keys you are logged in to, e.g. h-chat keys test nvidia nvidia-work');
  if (a.apiKey === b.apiKey) die(`${aId} and ${bId} are the same key.`);
  console.log(`This sends about ${(a.rpm ?? 40) + 2} tiny requests (1 output token each) to fill ${aId}'s minute, then one on ${bId}.`);
  console.log(c.grey(`${aId} can't be used for about a minute afterwards.`));
  if (!has('--yes', '-y')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question('Run the test? [y/N] ')).trim().toLowerCase();
    rl.close();
    if (answer !== 'y' && answer !== 'yes') process.exit(0);
  }
  const r = await testKeys(a, b, { onProgress: (n, total) => process.stdout.write(`\r  ${n}/${total} requests on ${aId}`) });
  process.stdout.write('\n');
  const color = r.verdict === 'separate' ? c.green : r.verdict === 'shared' ? c.red : c.light;
  console.log(color(`${r.verdict === 'separate' ? '✓ Separate limits' : r.verdict === 'shared' ? '✗ Shared limit' : '? Inconclusive'}: ${r.detail}`) + c.grey(` (${r.requests} requests)`));
  if (r.verdict === 'shared') { saveUserSetting('keyPoolShared', true); console.log(c.grey('The key pool is now off ("keyPoolShared": true in your settings).')); }
  if (r.verdict === 'separate' && settings.keyPoolShared === true) { saveUserSetting('keyPoolShared', false); console.log(c.grey('The key pool is back on.')); }
  process.exit(0);
}

if (cmd === 'models') {
  const providers = getProviders(settings);
  const pid = providers[opts.positional[0]] ? opts.positional.shift() : (settings.provider || 'nvidia');
  const p = providers[pid];
  const full = opts.positional[0] === 'all' && !!opts.positional.shift();
  const filter = opts.positional.join(' ').toLowerCase();
  if (!p.available) die(`You are not logged in to ${p.name}. ${loginHint(p.id)}`);
  try {
    const all = (await modelsFor(p, { all: full })).filter((m) => !filter || m.id.toLowerCase().includes(filter));
    console.log(c.bold(`${p.name} models`) + c.grey(`${filter ? ` matching "${filter}"` : ''} (${all.length})\n`));
    for (const m of all) console.log(`  ${p.id}:${m.id}` + (m.owned_by ? c.grey(`  · ${m.owned_by}`) : ''));
  } catch (e) { die(`Could not list ${p.name} models: ${e.message}`); }
  process.exit(0);
}

// `h-chat skills add|list|remove`: manage skills without starting a session.
/** Print the result of installSkills. */
function reportInstall(r, say) {
  say(c.bold(`\n  Installed ${r.installed.length} skill${r.installed.length === 1 ? '' : 's'}`) + c.grey(` into ${r.dest}`));
  if (r.installed.length) say('  ' + c.green(r.installed.join(', ')));
  for (const x of r.skipped) say(c.light(`  skipped ${x.name}: ${x.reason}`));
  for (const x of r.failed) say(c.red(`  failed ${x.spec}: ${x.reason}`));
  if (r.hint) say(c.light(`\n  ${r.hint}`));
}
const skillTarget = () => (has('--bundle') ? 'bundle' : has('--project') ? 'project' : 'user');

// `h-chat add "<npx line>"`: install any catalog component (skill, command, agent, mcp, hook, setting).
// The catalog's flags also work directly: h-chat add --command git-workflow/commit
if (cmd === 'add') {
  try {
    const flagKind = ADD_FLAGS.map((f) => [f, flags.has(f)]).find(([, on]) => on)?.[0];
    const spec = flagKind ? `${flagKind} ${opts.positional.join(',')}` : opts.positional;
    const { kind } = parseComponentSpec(spec);
    console.log(c.grey(`  Fetching ${kind}${kind.endsWith('s') ? '' : 's'} with claude-code-templates (this can take a minute)…`));
    const r = await installComponent(spec, { cwd: process.cwd(), target: has('--project') ? 'project' : 'user', force: has('--force'), log: (l) => console.log(c.grey('  │ ' + l)) });
    if (r.installed?.length) console.log(c.bold(`\n  Installed ${r.installed.length} ${kind}${r.installed.length === 1 ? '' : 's'}`) + c.grey(r.dest ? ` into ${r.dest}` : ''));
    if (r.installed?.length) console.log('  ' + c.green(r.installed.join(', ')));
    for (const x of r.failed ?? []) console.log(c.red(`  failed ${x.spec}: ${x.reason}`));
    if (kind === 'mcp') console.log(c.grey('\n  MCP servers start when the model first calls one of their tools (new sessions pick up new servers).'));
    if (kind === 'hook' || kind === 'setting') console.log(c.grey('\n  Hooks and settings apply to new sessions.'));
    process.exit(r.failed?.length ? 1 : 0);
  } catch (e) { die(e.message); }
}

if (cmd === 'skills') {
  const sub = (opts.positional.shift() || 'list').toLowerCase();
  if (sub === 'add' || sub === 'install') {
    try {
      console.log(c.grey('  Fetching skills with claude-code-templates (this can take a minute)…'));
      const r = await installSkills(opts.positional, { cwd: process.cwd(), target: skillTarget(), force: has('--force'), log: (l) => console.log(c.grey('  │ ' + l)) });
      reportInstall(r, (l) => console.log(l));
      if (skillTarget() === 'bundle' && r.installed.length) console.log(c.grey('\n  Bundled skills ship with HieriesChat: commit the skills/ folder so your team gets them.'));
      process.exit(r.failed.length ? 1 : 0);
    } catch (e) { die(e.message); }
  }
  if (sub === 'remove' || sub === 'rm' || sub === 'uninstall') {
    try { console.log(c.grey('  Removed ') + removeSkill(opts.positional[0], { cwd: process.cwd(), target: skillTarget() })); process.exit(0); }
    catch (e) { die(e.message); }
  }
  if (sub !== 'list' && sub !== 'ls') die('Usage: h-chat skills add "<skills or npx line>" [--bundle|--project] [--force] · h-chat skills list · h-chat skills remove <name> [--bundle|--project]');
  const all = [...loadSkills(process.cwd(), settings).values()];
  console.log(c.bold(`Skills (${all.length})\n`));
  for (const x of all) console.log('  ' + c.accent(x.name.padEnd(28)) + c.grey(`[${x.scope}] `) + truncate(x.description, Math.max(30, cols() - 46)));
  process.exit(0);
}

// ── Session ─────────────────────────────────────────────────────────────────
const printMode = has('-p', '--print') || !process.stdin.isTTY;
let session;
try {
  session = createSession({
    cwd: process.cwd(),
    settings,
    model: opts.model,
    thinking: has('--no-thinking') ? false : has('--thinking') ? true : undefined,
    maxTurns: opts.maxTurns ? Number(opts.maxTurns) : undefined,
    appendSystemPrompt: opts.appendSystemPrompt,
    permissions: {
      mode: opts.mode,
      skip: has('--dangerously-skip-permissions', '--skip-permissions'),
      allow: opts.allowedTools ? [opts.allowedTools] : [],
      deny: opts.disallowedTools ? [opts.disallowedTools] : [],
    },
  });
} catch (e) { die(e.message); }

function requireKey() {
  const p = session.provider;
  if (p.available) return;
  const others = Object.values(session.providers).filter((x) => x.available && !x.local).map((x) => x.id);
  const anyLogin = Object.values(session.providers).some((x) => x.available && !x.local);
  die((anyLogin ? `You are not logged in to ${p.name}. ` : 'You are not logged in. ') + loginHint(p.id) +
    (DEV ? `\n(Development checkout: ${p.keyEnv}=... in a .env file here, in ${here} or in ${HOME} works too.)` : '') +
    (others.length ? `\nProviders with keys: ${others.join(', ')}. Choose one with -m <provider>:<model>.` : ''));
}
requireKey();

const fmtK = (n) => (n >= 1_000_000 ? `${+(n / 1_048_576).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
async function loadModelInfo() {
  const info = await fetchModelInfo(session.provider, session.model);
  session.contextWindow = pinnedContextWindow(session.provider, session.model) ?? info?.context_window ?? info?.context_length ?? null;
  return info;
}
function contextLabel() {
  if (!session.contextWindow) return `${fmtK(session.contextTokens)} context`;
  const pct = (session.contextTokens / session.contextWindow) * 100;
  const txt = `${fmtK(session.contextTokens)}/${fmtK(session.contextWindow)} context (${pct < 1 && pct > 0 ? '<1' : Math.round(pct)}%)`;
  return pct >= 80 ? c.red(txt) : txt;
}

/** Move to another project folder (a resumed session may belong to one). */
function switchFolder(dir) {
  process.chdir(dir);
  session.cwd = dir;
  refreshSystemPrompt(session);
}

// ── Print mode ──────────────────────────────────────────────────────────────
async function readStdin(hasPrompt) {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    let data = '';
    let timer = hasPrompt ? setTimeout(() => resolve(data), 300) : null; // nothing piped in: don't wait forever
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { if (timer) { clearTimeout(timer); timer = null; } data += d; });
    process.stdin.on('end', () => { if (timer) clearTimeout(timer); resolve(data); });
    process.stdin.on('error', () => resolve(data));
  });
}

if (printMode) {
  if (flagContinue) {
    const last = listSessions(session.cwd)[0];
    if (last) resumeInto(session, loadSession(session.cwd, last.id));
  } else if (opts.session) {
    const found = findSession(opts.session, session.cwd);
    if (found.error) die(found.error);
    if (path.resolve(found.cwd).toLowerCase() !== path.resolve(session.cwd).toLowerCase()) switchFolder(found.cwd);
    resumeInto(session, loadSession(found.cwd, found.id));
  }
  const argPrompt = opts.positional.join(' ');
  const piped = await readStdin(!!argPrompt);
  let text = [argPrompt, piped.trim() && (argPrompt ? `<stdin>\n${piped.trim()}\n</stdin>` : piped.trim())].filter(Boolean).join('\n\n');
  if (!text.trim()) die('No prompt given. Usage: h-chat -p "your question"   or   echo text | h-chat -p "what is this?"');
  text = expandSlash(session, text)?.text ?? text;
  for (const w of [...warnings, ...await startSession(session)]) process.stderr.write(`[warn] ${w}\n`);
  const { content } = prepareInput(session, text, { file: opts.file, lines: opts.lines });
  process.exit(await runPrint(session, content, { format: opts.outputFormat || 'text', partial: has('--include-partial-messages') }));
}

// ── Interactive mode ────────────────────────────────────────────────────────
// One of these shows under the header at start-up. (The keys for every prompt are in the hint row.)
const TIPS = [
  'Esc twice on an empty prompt undoes the agent\'s file changes',
  '/btw <question> asks something on the side while a reply runs',
  'Alt+V pastes an image from the clipboard',
  'Shift+Enter, or \\ at the end of a line, starts a new line',
  '/plan has the agent plan first and touch no files until you approve',
  '/init writes a memory file so the agent knows this project',
  '/resume picks up an earlier conversation',
  '/theme switches colours: dark, light, halo and more',
  '/help lists every command',
];

/** The header: logo, name, model and folder, then a tip. */
function showHeader() {
  welcome({ ...session, version: VERSION });
  tipLine(TIPS[Math.floor(Math.random() * TIPS.length)]);
  line();
}

/** Load a saved conversation into the current session and show its last few exchanges. */
function resumeSession(id) {
  const d = loadSession(session.cwd, id);
  resumeInto(session, d);
  replay(d);
}

/** Print the tail of a saved conversation so you can see where you left off. */
function replay(d) {
  const msgs = d.messages;
  let start = msgs.length;
  let turns = 0;
  while (start > 0 && turns < 3) { start--; if (msgs[start].role === 'user') turns++; }
  line();
  line(c.grey(`  ── Resumed "${truncate(d.title, 50)}" · ${ago(d.updated)}${start ? ` · ${start} earlier messages hidden` : ''} ──`));
  line();
  for (const m of msgs.slice(start)) {
    if (m.role === 'user') {
      const lines = String(m.content).split('\n');
      line(c.grey('> ' + truncate(lines[0], cols() - 4) + (lines.length > 1 ? ` (+${lines.length - 1} lines)` : '')));
      line();
    } else if (m.role === 'assistant') {
      if (m.content) {
        const md = new MarkdownStream();
        const lines = m.content.trim().split('\n');
        md.write(lines.slice(0, 12).join('\n') + (lines.length > 12 ? `\n… (${lines.length - 12} more lines)` : ''));
        md.end();
      }
      for (const tc of m.tool_calls ?? []) {
        let args = {};
        try { args = JSON.parse(tc.function.arguments); } catch { /* cut-off call */ }
        const { label, arg } = describeCall(tc.function.name, args);
        toolHeader(label, arg);
      }
      if (m.content || m.tool_calls) line();
    }
  }
  const last = msgs[msgs.length - 1];
  const unfinished = last && (last.role !== 'assistant' || last.tool_calls || /\[interrupted by user\]$/.test(last.content || ''));
  if (unfinished) line(c.light('  The last task was stopped before it finished. Type ') + c.bold('continue') + c.light(' to pick it up.'));
  else line(c.grey('  Ready to continue.'));
  line();
}

/** Show saved conversations for this folder and let the user choose one. Returns true if resumed. */
async function pickSession() {
  const all = listSessions(session.cwd).filter((x) => x.id !== session.id);
  if (!all.length) { line(c.grey('  No saved conversations in this folder yet.')); return false; }
  const shown = all.slice(0, 15);
  const pick = await choose(`Resume a conversation ${c.grey(`(${session.cwd})`)}`, shown,
    (x) => truncate(x.title, cols() - 56) + c.grey(`  · ${ago(x.updated)} · ${x.messageCount} msgs · `) + c.light(x.id.slice(-6)),
    { prompt: 'number or session ID to resume (Enter to cancel)', typeLabel: 'Type a session ID…' });
  if (!pick) return false;
  if (typeof pick === 'object') { resumeSession(pick.id); return true; }
  return resumeById(pick);
}

/** Resume by full or partial session ID. If it belongs to another folder, switch to that folder. */
function resumeById(query) {
  const found = findSession(query, session.cwd);
  if (found.error) { line(c.red('  ' + found.error)); return false; }
  if (path.resolve(found.cwd).toLowerCase() !== path.resolve(session.cwd).toLowerCase()) {
    try { switchFolder(found.cwd); } catch { line(c.red(`  That session's folder no longer exists: ${found.cwd}`)); return false; }
    line(c.light(`  That session belongs to another folder; switched to ${found.cwd}`));
  }
  resumeSession(found.id);
  return true;
}

// ── Terminal input ──────────────────────────────────────────────────────────
// Full-screen mode (MiMoCode style) is the default on a terminal; --inline (or "tui": false in
// settings, or HIERIES_INLINE=1) keeps the scrollback mode. In full-screen mode src/tui/app.js owns
// the keyboard and the screen, so readline gets a dummy input and output and is never asked anything.
const TUI = !!(process.stdin.isTTY && process.stdout.isTTY && !has('--inline') && settings.tui !== false && !process.env.HIERIES_INLINE);
const rl = TUI
  ? readline.createInterface({ input: new PassThrough(), output: new Writable({ write: (_c, _e, cb) => cb() }), historySize: 200, terminal: true })
  : readline.createInterface({ input: process.stdin, output: process.stdout, historySize: 200, terminal: true });
let tui = null; // the full-screen app, once main() starts it
const PROMPT = () => promptBar(session.permissions.mode);

let busy = false;
let controller = null;
let lastCtrlC = 0;
let forceStop = null; // set while a reply runs: gives up on it when a stop isn't honoured
const FORCE_STOP_MS = 2000;

const interrupt = () => {
  if (busy && controller && !controller.signal.aborted) {
    controller.abort();
    out('\r\x1b[2K');
    const queued = typeahead?.queue.length;
    line(c.red('  Interrupted') + c.grey(queued ? ` · sending your queued message${queued === 1 ? '' : 's'} next` : ' · what should HieriesChat do instead?'));
    // Something may not respond to the stop (a stuck command or connection): don't keep the
    // keyboard hostage, return to the prompt anyway.
    const stopOf = forceStop;
    setTimeout(() => { if (stopOf && forceStop === stopOf) stopOf(); }, FORCE_STOP_MS).unref?.();
  } else if (busy && controller?.signal.aborted && forceStop) {
    forceStop(); // Esc / Ctrl+C again: stop waiting now
  } else if (busy && !controller && aside && !aside.a.done) {
    aside.ctl.abort(); // Esc while the side question finishes after the reply
  }
};

rl.on('SIGINT', () => {
  if (busy) return interrupt();
  if (rl.line) { rl.write(null, { ctrl: true, name: 'u' }); return; }
  if (Date.now() - lastCtrlC < 2000) exit();
  lastCtrlC = Date.now();
  out('\n' + c.grey('  Press Ctrl+C again to exit') + '\n');
  rl.prompt();
});

process.stdin.on('keypress', (_s, key) => {
  if (busy && key?.name === 'escape' && !asking) interrupt();
});

let asking = false;
async function ask(question) {
  if (tui) {
    asking = true;
    try { return await tui.ask(question, { signal: controller?.signal }); } finally { asking = false; }
  }
  asking = true;
  typeahead?.suspend(); // the question takes the keyboard; what you typed so far is kept
  try {
    rl.write(null, { ctrl: true, name: 'u' }); // clear anything typed while busy
    // Ctrl+C during a permission prompt aborts the question too (it throws, never answers "yes").
    return await rl.question(question, controller ? { signal: controller.signal } : undefined);
  } finally { asking = false; typeahead?.resume(); }
}

let selectMenu = null; // set once the key handler is attached (TTY only)
let typeahead = null; // typing while a reply runs (TTY only): see src/typeahead.js
/** Arrow-key menu; resolves to the chosen index or -1. */
async function select(opts) {
  if (tui) {
    asking = true;
    try { return await tui.select(opts); } finally { asking = false; }
  }
  asking = true;
  typeahead?.suspend();
  try {
    rl.write(null, { ctrl: true, name: 'u' }); // clear anything typed while busy
    return await selectMenu(opts);
  } finally { asking = false; typeahead?.resume(); }
}

// ── /btw side questions ─────────────────────────────────────────────────────
let aside = null; // { a: { question, text, done, error }, ctl, promise } while one is shown

/** The finished side question, printed into the transcript (it isn't part of the conversation). */
function printAside(a) {
  line(c.accent('  ✻ btw ') + c.light(a.question));
  const body = a.error ? [a.error] : a.text.trim() ? wrap(a.text.trim(), cols() - 6) : ['(cancelled)'];
  for (const r of body) line((a.error ? c.red : c.grey)('    ' + r));
  line();
}

/** Ask a side question while a reply runs; the answer streams into the rows under the output. */
function startAside(question) {
  aside?.ctl.abort();
  const a = { question, text: '', done: false, error: '' };
  const ctl = new AbortController();
  const show = () => { if (aside?.a === a) typeahead?.setAside(a); };
  const promise = askAside(session, question, { signal: ctl.signal, onText: (t) => { a.text += t; show(); } })
    .catch((e) => { if (!isAbort(e)) a.error = 'Error: ' + String(e.message).slice(0, 300); })
    .finally(() => { a.done = true; show(); });
  aside = { a, ctl, promise };
  show();
}

function exit() {
  try { session.persist(); } catch { /* ignore */ }
  tui?.stop(); // back to the normal screen before saying goodbye
  line();
  if (session.messages.some((m) => m.role === 'user')) {
    line(c.grey('  Resume this conversation with: ') + c.light(`h-chat resume ${session.id.slice(-6)}`) + c.grey(`  (full ID ${session.id})`));
  }
  line(c.grey('  Goodbye! ') + c.accent(MARK));
  rl.close();
  process.exit(0);
}

/**
 * Let the user pick from a list: an arrow-key menu on a terminal, a numbered list otherwise.
 * typeLabel adds a last option to type a value instead. Returns the item, typed text, or null.
 */
async function choose(title, items, render, { prompt: promptText = 'number (Enter to cancel)', typeLabel, initial = 0 } = {}) {
  if (selectMenu) {
    line();
    const options = items.map(render);
    if (typeLabel) options.push(c.grey(typeLabel));
    const i = await select({ question: c.bold(title), options, initial });
    if (i < 0) { line(c.grey('  Cancelled')); return null; }
    if (typeLabel && i === items.length) {
      const a = (await rl.question(c.accent('  ❯ '))).trim();
      if (!a) { line(c.grey('  Cancelled')); return null; }
      return a;
    }
    return items[i];
  }
  line();
  line(c.bold('  ' + title));
  line();
  items.forEach((x, i) => line('  ' + c.accent(String(i + 1).padStart(3) + '.') + ' ' + render(x)));
  line();
  const a = (await rl.question(c.accent(`  ${promptText} ❯ `))).trim();
  if (!a) { line(c.grey('  Cancelled')); return null; }
  const n = Number(a);
  if (Number.isInteger(n) && n >= 1 && n <= items.length) return items[n - 1];
  return a;
}

// ── Model, theme, provider pickers ──────────────────────────────────────────
async function switchModel(spec) {
  try { setModel(session, spec); } catch (e) { line(c.red('  ' + e.message)); return; }
  const p = session.provider;
  if (!p.available) line(c.red(`  Warning: ${p.name} has no API key (set ${p.keyEnv}). Requests will fail.`));
  const info = await loadModelInfo();
  refreshSystemPrompt(session);
  // A model the provider says doesn't exist is used for this session only, not saved as the default.
  if (info !== null) saveUserSetting('model', session.modelSpec);
  // A model that isn't in your list yet joins it (settings.models), unless the provider says it doesn't exist.
  let added = false;
  if (info !== null && !(p.models ?? []).includes(session.model)) {
    p.models = [...(p.models ?? []), session.model];
    settings.models = [...new Set([...(settings.models ?? []), session.modelSpec])];
    addUserSettingItem('models', session.modelSpec);
    added = true;
  }
  line(c.grey('  Model set to ') + c.light(session.modelSpec) +
    (info ? c.grey(session.contextWindow ? ` · ${fmtK(session.contextWindow)} context` : '') + (info.supports_tools === false ? c.red(' · no tool support!') : '')
      : info === null ? c.red(` · not in ${p.name}'s model list`) : '') + c.grey(info === null ? ' · this session only, not saved' : ' · saved as default') +
    (added ? c.grey(' · added to your model list') : ''));
}

async function pickModel() {
  // Only the pinned models (plus any listed in settings.models); other models: /models all, or /model <spec>.
  const pinned = Object.values(session.providers).filter((p) => p.available && !p.auto)
    .flatMap((p) => (p.models ?? []).map((m) => `${p.id}:${m}`));
  const options = [...new Set([...pinned, ...(settings.models ?? [])])];
  if (!options.includes(session.modelSpec)) options.unshift(session.modelSpec);
  const pick = await choose('Choose a model', options, (s) => (s === session.modelSpec ? s + c.grey('  (current)') : s),
    { prompt: 'number, or type provider:model (Enter to cancel; /models all to browse every model)', typeLabel: 'Type a provider:model…' });
  if (pick) await switchModel(pick);
}

async function browseModels(args) {
  const pid = session.providers[args[0]] ? args.shift() : session.provider.id;
  const p = session.providers[pid];
  if (!p.available) { line(c.red(`  ${p.name} has no API key (set ${p.keyEnv}).`)); return; }
  const full = args[0] === 'all' && !!args.shift();
  const filter = args.join(' ').toLowerCase();
  let all;
  try { all = await modelsFor(p, { all: full }); } catch (e) { line(c.red(`  Could not list ${p.name} models: ${e.message}`)); return; }
  const matches = all.filter((m) => !filter || m.id.toLowerCase().includes(filter));
  if (!matches.length) { line(c.grey(`  No ${p.name} models match "${filter}".`)); return; }
  const shown = matches.slice(0, 40);
  const pick = await choose(`${p.name} models${filter ? ` matching "${filter}"` : ''} (${matches.length}${matches.length > 40 ? ', first 40 shown: add a filter to narrow' : ''})`,
    shown, (m) => m.id + (m.owned_by ? c.grey(`  · ${m.owned_by}`) : ''), { typeLabel: 'Type a provider:model…' });
  if (pick) await switchModel(typeof pick === 'string' ? pick : `${p.id}:${pick.id}`);
}

async function pickTheme(name) {
  if (!name) {
    const sample = (t) => { const was = currentTheme(); setTheme(t); const s = c.accent('■') + c.indigo('■') + c.light('■') + c.green('■') + c.red('■') + c.grey('■'); setTheme(was); return s; };
    const names = Object.keys(THEMES);
    const pick = await choose('Choose a theme', names, (t) => `${t.padEnd(14)} ${THEMES[t] ? sample(t) : c.grey('(no colour)')}${t === currentTheme() ? c.grey('  (current)') : ''}`,
      { initial: Math.max(0, names.indexOf(currentTheme())) });
    if (!pick) return;
    name = pick;
  }
  if (!setTheme(name)) { line(c.red(`  Unknown theme "${name}". Themes: ${Object.keys(THEMES).join(', ')}`)); return; }
  saveUserSetting('theme', name);
  line(c.accent('  ') + `Theme set to ${c.bold(name)}` + c.grey(' · saved'));
}

/** Switch permission mode. UltraCode must be confirmed by typing "yes". */
async function pickMode(name) {
  let mode = name ? normalizeMode(name) : null;
  if (name && !mode) { line(c.red(`  Unknown mode "${name}". Modes: ${MODES.join(', ')}`)); return; }
  if (!mode) {
    const pick = await choose('Permission mode', MODES, (m) => `${modeBadge(m)}${' '.repeat(Math.max(1, 11 - m.length))}${c.grey(MODE_INFO[m])}${m === session.permissions.mode ? c.grey('  (current)') : ''}`,
      { initial: Math.max(0, MODES.indexOf(session.permissions.mode)) });
    if (!pick) return;
    mode = normalizeMode(pick);
    if (!mode) { line(c.red(`  Unknown mode "${pick}".`)); return; }
  }
  if (mode === 'ultracode' && session.permissions.mode !== 'ultracode') {
    line();
    line(c.red(c.bold('  UltraCode: nothing will ask for approval.')));
    line(c.red('  The model can delete files, force-push, read .env secrets and touch any path on this computer.'));
    const a = (await rl.question(c.accent('  Type "yes" to switch to UltraCode ❯ '))).trim().toLowerCase();
    if (a !== 'yes') { line(c.grey('  Cancelled; still in ') + modeBadge(session.permissions.mode)); return; }
  }
  if (mode === 'plan' && session.permissions.mode !== 'plan') planReturnMode = session.permissions.mode;
  setPermissionMode(session, mode);
  // Plan mode is for one task at a time, so it is never saved as the default.
  if (mode !== 'plan') saveUserSetting('permissions', { ...(readUserPermissions()), mode });
  line(c.grey('  Permission mode: ') + modeBadge(mode) + c.grey(` · ${MODE_INFO[mode]}${mode === 'plan' ? '' : ' · saved as default'}`));
}

/** The permissions object in the user settings file (so saving the mode keeps allow/deny). */
function readUserPermissions() {
  try { return JSON.parse(fs.readFileSync(USER_SETTINGS, 'utf8')).permissions ?? {}; } catch { return {}; }
}

/** Shift+Tab at the prompt: Auto → Manual → Plan → Auto (UltraCode only through /mode). The status line shows it. */
function cycleMode() {
  const mode = nextMode(session.permissions.mode);
  if (mode === 'plan') planReturnMode = session.permissions.mode;
  setPermissionMode(session, mode);
  if (atPrompt && !tui) recolorInput();
}

/** Repaint the input's bar in the current mode's colour (the footer under it is redrawn by the caller). */
function recolorInput() {
  if (!process.stdout.isTTY) return;
  // The padding row sits above the lines already entered and the rows of this line before the cursor.
  const { cursorRow } = inputRows(width(rl.getPrompt()), rl.line ?? '', rl.cursor ?? 0, termCols());
  const up = lastInputRows + cursorRow + 1;
  if (up < (process.stdout.rows || 24)) out(`\x1b7\x1b[${up}A\r` + promptBar(session.permissions.mode, true) + '\x1b8');
  rl.setPrompt(PROMPT());
  if (typeof rl._refreshLine === 'function') rl._refreshLine();
}

/** The mode to go back to when plan mode is turned off with /plan off. */
let planReturnMode = 'auto';

/** Print the current plan, if there is one. */
function showPlan() {
  if (!session.plan) { line(c.grey('  Already in plan mode. No plan written yet.')); return; }
  line(c.grey('  Current plan') + (session.plan.file ? c.grey(` · ${session.plan.file}`) : ''));
  line();
  for (const r of planRows(session.plan.text, cols() - 6)) line('     ' + r);
}

// ── Undo / rewind (checkpoints) ─────────────────────────────────────────────
/**
 * /undo: put back the files the newest reply changed. /rewind (or Esc Esc): choose a message and
 * put back everything changed from it on. "force" skips the check for files you edited since.
 */
async function undoCommand(pick, arg) {
  const turns = listTurns(session);
  if (!turns.length) {
    line(c.grey('  Nothing to undo: HieriesChat has not changed any files in this session. (Changes made by shell commands are not tracked.)'));
    return;
  }
  const relPath = (f) => path.relative(session.cwd, f) || f;
  let target = turns[0];
  if (pick) {
    const count = (t) => t.files.length + t.moves.length;
    const chosen = await choose('Put files back to how they were before…', turns,
      (t) => truncate(t.label || '(no message)', cols() - 44) + c.grey(`  · ${ago(t.at)} · ${count(t)} file${count(t) === 1 ? '' : 's'}`),
      { prompt: 'number (Enter to cancel)' });
    if (!chosen) return;
    if (typeof chosen !== 'object') { line(c.grey('  Cancelled')); return; }
    target = chosen;
  }
  let r = undoFrom(session, target.id, { force: /\bforce\b/.test(arg) });
  if (r.conflicts.length) {
    line(c.light('  These files were changed after HieriesChat wrote them:'));
    for (const f of r.conflicts) line('    ' + c.light(relPath(f)));
    const question = 'Undo anyway? Your later changes to these files will be lost.';
    const yes = selectMenu
      ? (await select({ question: c.bold(question), options: ['Undo anyway', 'Cancel'], initial: 1 })) === 0
      : /^y/i.test((await rl.question(c.accent(`  ${question} (y/N) ❯ `))).trim());
    if (!yes) { line(c.grey('  Nothing changed.')); return; }
    r = undoFrom(session, target.id, { force: true });
  }
  const rows = [
    ...r.restored.map((f) => c.green('  ↺ ') + c.light(relPath(f))),
    ...r.deleted.map((f) => c.red('  ✕ ') + c.light(relPath(f)) + c.grey(' (created by HieriesChat, removed)')),
    ...r.moved.map((m) => c.green('  ↺ ') + c.light(m.split(' → ').map(relPath).join(' → '))),
    ...r.skipped.map((s) => c.grey('  · skipped ' + s)),
  ];
  line(c.grey(`  Undid the file changes of ${r.turns} repl${r.turns === 1 ? 'y' : 'ies'}`) + c.grey(target.label ? ` (from "${truncate(target.label, 50)}")` : ''));
  for (const row of rows) line('   ' + row);
  line(c.grey('  Shell command effects are not undone.'));
  const changed = [...r.restored, ...r.deleted].map(relPath);
  session.pendingNotes = [...(session.pendingNotes ?? []),
    `The user undid your file changes from ${r.turns} earlier turn${r.turns === 1 ? '' : 's'}${target.label ? ` (starting with "${truncate(target.label, 80)}")` : ''}. ` +
    `These files are back to how they were before: ${changed.join(', ') || '(none)'}${r.moved.length ? `; moves reversed: ${r.moved.map((m) => m.split(' → ').map(relPath).join(' → ')).join(', ')}` : ''}. ` +
    'Read them again before editing; do not redo those changes unless asked.'];
}

// ── Paste, drag and drop, clipboard ─────────────────────────────────────────
let pasted = []; // attachments of the message being typed; their chips are [Image #1] etc.
let promptNote = ''; // one line shown under the prompt (e.g. why a paste was not attached)

/** Turn a paste into chips: dropped files, or long text. null: insert the text as typed. */
function onPaste(text) {
  promptNote = '';
  const files = pastedFiles(text, session.cwd);
  if (files) {
    const chips = [];
    for (const f of files) {
      const r = path.relative(session.cwd, f);
      // A text file inside the project: an @mention, the same as typing it.
      if (!imageMime(f) && !r.startsWith('..') && !path.isAbsolute(r)) { chips.push('@' + r.replace(/\\/g, '/')); continue; }
      const a = fileAttachment(f, attachedBytes(pasted));
      if (a.error) { promptNote = a.error; continue; }
      pasted.push(a);
      chips.push(chipLabel(a, pasted.length));
    }
    if (pasted.some((a) => a.kind === 'image') && !supportsVision(session.provider, session.model, settings)) {
      promptNote = `${session.model} can't read images; it will only be told an image was attached. Pick a vision model with /model.`;
    }
    return chips.length ? chips.join(' ') + ' ' : '';
  }
  const t = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (t.split('\n').length >= PASTE_CHIP_LINES || t.length >= PASTE_CHIP_CHARS) {
    pasted.push({ kind: 'paste', text: t });
    return chipLabel(pasted.at(-1), pasted.length) + ' ';
  }
  return null;
}

/** Alt+V / Ctrl+V: attach the clipboard's image (or copied files). */
async function onClipboard() {
  promptNote = 'Reading the clipboard…';
  suggestions.refresh();
  let r = {};
  try { r = await readClipboard(); } catch { /* treated as empty */ }
  promptNote = '';
  if (r.files?.length) return onPaste(r.files.map((f) => `"${f}"`).join(' ')) ?? '';
  if (r.images?.length) return onPaste(`"${r.images[0]}"`) ?? '';
  promptNote = 'The clipboard has no image or file to attach. (Paste text with your terminal\'s paste key.)';
  suggestions.refresh();
  return null;
}

// ── Slash commands ──────────────────────────────────────────────────────────
const HELP = [
  [c.bold('Conversation'), ''],
  ['/clear', 'start a new conversation (the old one stays saved)'],
  ['/home', 'back to the home screen (your conversation carries on)'],
  ['/btw <question>', 'quick side question, answered without tools; works while a reply is running'],
  ['/terminal-setup', 'make Shift+Enter add a new line in Windows Terminal or VS Code'],
  ['/compact [focus]', 'summarize the conversation to free up context (also automatic near the limit)'],
  ['/resume [id]', 'continue an earlier conversation (lists them if no ID given)'],
  ['/id', 'show this conversation\'s session ID'],
  ['/todos', 'show the current task list'],
  ['/undo', 'put back every file the last reply changed (also Esc Esc → /rewind)'],
  ['/rewind', 'pick an earlier message and put the files back to how they were before it'],
  [c.bold('Model & look'), ''],
  ['/model [spec]', 'pick or set the model, e.g. /model groq:llama-3.3-70b-versatile'],
  ['/models [prov] [all] [q]', 'browse a provider\'s pinned models; all: every model, e.g. /models nvidia all llama'],
  ['/providers', 'providers and whether their API key is set'],
  ['/theme [name]', 'change the colour theme'],
  ['/plan [task|off]', 'plan mode: explore read-only and agree a plan before anything changes'],
  ['/mode [name]', 'permission mode: auto, manual, plan or ultracode'],
  ['/think [auto]', 'toggle the model\'s reasoning; /think auto: skip it on small, clear edits (on by default)'],
  ['/effort', 'how hard the model thinks: low, medium, high (or off)'],
  [c.bold('Project'), ''],
  ['/init', `analyze the project and write ${MEMORY_FILE}`],
  ['/memory [add …]', `show memory files, or add a note to ${MEMORY_FILE}`],
  ['/skills [new n]', 'list skills, or create one in .hierieschat/skills'],
  ['/skills add <list>', 'install skills from claude-code-templates (--bundle, --project, --force)'],
  ['/add <npx line>', 'install any catalog component: skill, command, agent, mcp, hook, setting'],
  ['/<skill> [task]', 'run a skill directly, e.g. /frontend-design landing page'],
  ['/commands', 'list custom commands (.hierieschat/commands/*.md)'],
  ['/hooks', 'list configured hooks'],
  ['/mcp', 'list configured MCP servers'],
  ['/config', 'show settings files and values'],
  ['/status', 'model, provider, context and rate usage'],
  ['/update', 'install the newest HieriesChat (then exit and start h-chat again)'],
  ['/stats', 'tokens, cache hits, speed and retries for this session'],
  ['/agents', 'Cavalry and Infantry sent in this session, and the agent types you can send'],
  ['/exit', 'quit (or Ctrl+C twice)'],
  ['', ''],
  [c.bold('Shortcuts'), ''],
  ['@path[#L1-20]', 'attach a file (or lines of it) to your message'],
  ['Paste / drag a file', 'images become [Image #1]; other files (PDF, Word, Excel, PowerPoint, zip…) and long text become chips; Alt+V pastes a clipboard image'],
  ['/ mid-message', 'list skills and custom commands to name in your request'],
  ['Esc Esc', 'on an empty prompt: undo the agent\'s file changes (/rewind)'],
  ['Shift+Tab', 'cycle modes: auto → manual → plan'],
  ['Esc / Ctrl+C', 'interrupt the current response'],
  ['Shift+Enter', 'new line in your message (also Ctrl+J, or \\ at line end; see /terminal-setup)'],
  ['Typing while busy', 'Enter queues the message: queued messages are sent when the reply finishes'],
  ['↑ / ↓', 'previous inputs'],
];

/**
 * How to make Shift+Enter add a new line. Most terminals send the same key for Enter and Shift+Enter,
 * so the terminal is told to send ESC[13;2u for Shift+Enter instead, which HieriesChat reads as "new line".
 */
function terminalSetup() {
  const seq = '\\u001b[13;2u';
  const wt = [
    c.bold('Windows Terminal') + c.grey(' · Settings → Open JSON file, then add to "actions" and "keybindings":'),
    c.light(`  "actions":     [ { "command": { "action": "sendInput", "input": "${seq}" }, "id": "User.hchat.newline" } ],`),
    c.light('  "keybindings": [ { "id": "User.hchat.newline", "keys": "shift+enter" } ]'),
  ];
  const vs = [
    c.bold('VS Code terminal') + c.grey(' · Command Palette → "Preferences: Open Keyboard Shortcuts (JSON)", then add:'),
    c.light(`  { "key": "shift+enter", "command": "workbench.action.terminal.sendSequence", "args": { "text": "${seq}" }, "when": "terminalFocus" }`),
  ];
  const inVsCode = process.env.TERM_PROGRAM === 'vscode';
  const inWt = !!process.env.WT_SESSION;
  line(c.grey('  Shift+Enter adds a new line when your terminal reports it. Ctrl+J and "\\" then Enter work everywhere; Alt+Enter where the terminal does not use it (Windows Terminal uses it for full screen).'));
  line();
  for (const r of inVsCode ? vs : inWt ? wt : [...wt, '', ...vs]) line('  ' + r);
  line();
  line(c.grey('  Then restart HieriesChat. (Kitty, WezTerm, Ghostty and iTerm2 with CSI u already report Shift+Enter.)'));
}

/** Everything the "/" suggestion list can offer: built-ins, then custom commands, skills and agent types. */
function suggestionItems() {
  const items = [{ name: 'help', args: '', desc: 'all commands and shortcuts', kind: 'builtin' }];
  for (const [k, v] of HELP) {
    if (!k.startsWith('/') || k.startsWith('/<')) continue;
    const [name, ...args] = k.slice(1).split(' ');
    items.push({ name, args: args.join(' '), desc: v, kind: 'builtin' });
  }
  const seen = new Set(items.map((i) => i.name));
  for (const x of session.commands?.values() ?? []) if (!seen.has(x.name)) { items.push({ name: x.name, args: '', desc: x.description, kind: 'command' }); seen.add(x.name); }
  for (const x of session.skills?.values() ?? []) if (!seen.has(x.name)) { items.push({ name: x.name, args: '<task>', desc: x.description, kind: 'skill' }); seen.add(x.name); }
  for (const x of session.agentTypes?.values() ?? []) if (!x.builtin && !seen.has(x.name)) { items.push({ name: x.name, args: '<task>', desc: x.description, kind: 'agent' }); seen.add(x.name); }
  return items;
}

/** Returns a prompt string to send to the model, or nothing. */
async function command(input) {
  const [name, ...rest] = input.trim().split(/\s+/);
  const argText = input.trim().slice(name.length).trim();
  switch (name.toLowerCase()) {
    case '/help': case '?':
      line();
      for (const [k, v] of HELP) line('  ' + c.accent(k.padEnd(20)) + c.grey(v));
      if (session.commands.size) line('\n  ' + c.grey(`Custom commands: ${[...session.commands.keys()].map((k) => '/' + k).join(' ')}`));
      line();
      return;
    case '/resume': case '/continue':
      if (await (rest[0] ? Promise.resolve(resumeById(rest[0])) : pickSession())) await loadModelInfo();
      return;
    case '/id':
      line(c.grey('  Session ID ') + c.light(session.id) + c.grey(' · resume later with ') + c.light(`h-chat resume ${session.id.slice(-6)}`));
      return;
    case '/clear':
      resetHistory(session);
      resetPermissions(session);
      if (tui) { tui.clearSession(); return; } // empty the chat pane; stay in the session view (/home goes home)
      console.clear();
      showHeader();
      line(c.grey('  Conversation cleared'));
      return;
    case '/home':
      // Full screen: show the home screen; the next message goes on with the same conversation.
      if (tui) { tui.goHome(); return; }
      console.clear();
      showHeader();
      if (session.messages.some((m) => m.role === 'user')) line(c.grey('  Your conversation carries on · /clear starts a new one'));
      return;
    case '/btw': {
      if (!argText) { line(c.grey('  Usage: /btw <question>. A quick side question, answered without tools and kept out of the conversation.')); return; }
      busy = true;
      controller = new AbortController();
      const spin = new Spinner();
      spin.start('Answering');
      const a = { question: argText, text: '', done: false, error: '' };
      try { a.text = await askAside(session, argText, { signal: controller.signal }); }
      catch (e) { if (!isAbort(e)) a.error = 'Error: ' + String(e.message).slice(0, 300); }
      finally { spin.stop(); busy = false; controller = null; }
      printAside(a);
      return;
    }
    case '/terminal-setup':
      terminalSetup();
      return;
    case '/compact': {
      if (session.messages.length < 3) { line(c.grey('  Nothing to compact yet.')); return; }
      busy = true;
      controller = new AbortController();
      const r = createRenderer();
      try {
        const res = await compactHistory(session, { signal: controller.signal, instructions: argText, resume: r.resume, pause: r.pause });
        session.persist?.();
        line(res ? c.grey(`  Conversation compacted: ~${res.before.toLocaleString()} → ~${res.after.toLocaleString()} tokens · `) + c.grey(contextLabel())
          : c.grey('  Nothing to compact yet.'));
      } catch (e) {
        r.stop();
        line(isAbort(e) ? c.grey('  Compacting stopped.') : c.red('  Could not compact: ' + String(e.message).slice(0, 800)));
      } finally { busy = false; controller = null; }
      return;
    }
    case '/effort': {
      const levels = session.provider.effortLevels ?? ['low', 'medium', 'high'];
      const want = argText.toLowerCase();
      if (!want) {
        line(c.grey('  Effort ') + c.light(session.effort ?? 'model default') + c.grey(` · choose ${levels.join(', ')} or off`));
        return;
      }
      if (want === 'off' || want === 'default') { session.effort = undefined; line(c.grey('  Effort: model default')); return; }
      if (!levels.includes(want)) { line(c.red(`  Unknown effort "${want}". Choose ${levels.join(', ')} or off.`)); return; }
      if (session.provider.type !== 'anthropic' && effortFields(session.provider, session.model, want) === null) {
        line(c.grey(`  ${session.model} has no effort setting; nothing changes. Add one with "effort" in its modelOptions.`));
        return;
      }
      session.effort = want;
      line(c.grey('  Effort ') + c.green(want));
      return;
    }
    case '/think':
      if (rest[0]?.toLowerCase() === 'auto') {
        const want = rest[1]?.toLowerCase();
        session.autoThinking = want === 'on' ? true : want === 'off' ? false : !session.autoThinking;
        saveUserSetting('autoThinking', session.autoThinking);
        line(c.grey('  Auto thinking ') + (session.autoThinking ? c.green('on') + c.grey(' · small, clear edits skip extended thinking') : c.grey('off · every message uses the thinking setting')) + c.grey(' · saved'));
        return;
      }
      session.thinking = !session.thinking;
      line(c.grey('  Thinking ') + (session.thinking ? c.green('on') : c.grey('off')) + (session.autoThinking ? c.grey(' · auto: small, clear edits skip it (/think auto to change)') : ''));
      return;
    case '/undo': case '/rewind':
      await undoCommand(name.toLowerCase() === '/rewind', argText.toLowerCase());
      return;
    case '/model':
      if (rest[0]) await switchModel(rest[0]);
      else await pickModel();
      return;
    case '/models':
      await browseModels(rest);
      return;
    case '/providers':
      line();
      for (const r of providerLines(session.providers, session.provider.id)) line('  ' + r);
      line(c.grey('\n  Log in to a provider with: h-chat login <provider>  (extra NVIDIA keys: h-chat login nvidia-<name>)'));
      return;
    case '/theme':
      await pickTheme(rest[0]);
      return;
    case '/mode':
      await pickMode(rest[0]);
      return;
    case '/plan': {
      const sub = argText.toLowerCase();
      if (['off', 'exit', 'stop', 'done'].includes(sub)) {
        if (session.permissions.mode !== 'plan') { line(c.grey('  Plan mode is not on.')); return; }
        setPermissionMode(session, planReturnMode === 'plan' ? 'auto' : planReturnMode);
        line(c.grey('  Plan mode off · ') + modeBadge(session.permissions.mode));
        return;
      }
      if (sub === 'show' || sub === 'open') { showPlan(); return; }
      if (session.permissions.mode !== 'plan') {
        planReturnMode = session.permissions.mode;
        setPermissionMode(session, 'plan');
        line(c.grey('  ') + 'Turned on plan mode' + c.grey(argText ? '' : ' · describe the task and I\'ll explore and come back with a plan'));
        return argText || undefined;
      }
      if (argText) return argText;
      showPlan();
      return;
    }
    case '/todos':
      if (!session.todos.length) line(c.grey('  No tasks yet. The model creates a list for multi-step work.'));
      else for (const r of renderTodos(session.todos)) line('  ' + r);
      return;
    case '/memory':
      if (rest[0] === 'add' && rest.length > 1) {
        const f = addMemory(session.cwd, argText.slice(3));
        refreshSystemPrompt(session);
        line(c.grey('  Added to ') + c.light(f));
        return;
      }
      if (!session.memory.length) line(c.grey(`  No memory files. Run /init to create ${MEMORY_FILE}, or /memory add <note>.`));
      for (const m of session.memory) line(c.grey(`  ${m.scope.padEnd(8)} `) + c.light(m.file) + c.grey(` · ${m.content.split('\n').length} lines`));
      return;
    case '/skills': {
      if (rest[0] === 'add' || rest[0] === 'install') {
        const target = /--bundle\b/.test(argText) ? 'bundle' : /--project\b/.test(argText) ? 'project' : 'user';
        const spec = argText.replace(/^\S+/, '').replace(/--(bundle|project|user|force)\b/g, '');
        line(c.grey('  Fetching skills with claude-code-templates (this can take a minute)…'));
        busy = true;
        controller = new AbortController();
        try {
          const r = await installSkills(spec, { cwd: session.cwd, target, force: /--force\b/.test(argText), signal: controller.signal, log: (l) => line(c.grey('  │ ' + truncate(l, cols() - 6))) });
          reportInstall(r, (l) => line(l));
          refreshSystemPrompt(session);
          line(c.grey(`\n  ${session.skills.size} skills available now.`));
        } catch (e) { line(c.red('  ' + String(e.message).slice(0, 800))); }
        finally { busy = false; controller = null; }
        return;
      }
      if (rest[0] === 'remove' || rest[0] === 'rm') {
        const target = /--bundle\b/.test(argText) ? 'bundle' : /--project\b/.test(argText) ? 'project' : 'user';
        try { line(c.grey('  Removed ') + c.light(removeSkill(rest[1], { cwd: session.cwd, target }))); refreshSystemPrompt(session); }
        catch (e) { line(c.red('  ' + e.message)); }
        return;
      }
      if (rest[0] === 'new') {
        const n = (rest[1] || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
        if (!n) { line(c.red('  Usage: /skills new <name>')); return; }
        const dir = path.join(projectDir(session.cwd), 'skills', n);
        const file = path.join(dir, 'SKILL.md');
        if (fs.existsSync(file)) { line(c.red(`  ${file} already exists.`)); return; }
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, SKILL_TEMPLATE(n));
        refreshSystemPrompt(session);
        line(c.grey('  Created ') + c.light(file) + c.grey('. Edit it, or ask me to fill it in using the skill-creator skill.'));
        return;
      }
      if (!session.skills.size) { line(c.grey('  No skills found.')); return; }
      line();
      for (const s of session.skills.values()) {
        line('  ' + c.accent(('/' + s.name).padEnd(24)) + c.grey(`[${s.scope}] `) + truncate(s.description, cols() - 42));
      }
      line(c.grey('\n  The model loads a skill by itself when a task matches; /<skill> [task] runs one directly.'));
      return;
    }
    case '/add': {
      // /add "<npx line>" — install any catalog component (skill, command, agent, mcp, hook, setting).
      const target = /--project\b/.test(argText) ? 'project' : 'user';
      busy = true;
      controller = new AbortController();
      try {
        const r = await installComponent(argText, { cwd: session.cwd, target, force: /--force\b/.test(argText), signal: controller.signal, log: (l) => line(c.grey('  │ ' + truncate(l, cols() - 6))) });
        if (r.installed?.length) line(c.green(`  Installed ${r.installed.length}: ` + r.installed.join(', ')) + c.grey(r.dest ? ` → ${r.dest}` : ''));
        for (const x of r.failed ?? []) line(c.red(`  failed ${x.spec}: ${x.reason}`));
        refreshSystemPrompt(session);
        line(c.grey('  New sessions pick up commands, agents, MCP servers and hooks.'));
      } catch (e) { line(c.red('  ' + String(e.message).slice(0, 800))); }
      finally { busy = false; controller = null; }
      return;
    }
    case '/commands':
      if (!session.commands.size) { line(c.grey(`  No custom commands. Add Markdown files to ${path.join(projectDir(session.cwd), 'commands')} or ${path.join(HOME, 'commands')}.`)); return; }
      for (const x of session.commands.values()) line('  ' + c.accent(('/' + x.name).padEnd(24)) + c.grey(`[${x.scope}] `) + truncate(x.description, cols() - 42));
      return;
    case '/hooks': {
      const hooks = settings.hooks ?? {};
      let any = false;
      for (const ev of HOOK_EVENTS) for (const h of hooks[ev] ?? []) {
        any = true;
        line('  ' + c.accent(ev.padEnd(18)) + c.grey(h.matcher ? `[${h.matcher}] ` : '') + truncate(h.command ?? h.hooks?.map((x) => x.command).join(' && ') ?? '', cols() - 40));
      }
      if (!any) line(c.grey('  No hooks configured. Add a "hooks" section to settings.json (see README).'));
      return;
    }
    case '/mcp': {
      const servers = session.mcp ?? new Map();
      if (!servers.size) { line(c.grey('  No MCP servers configured. Add "mcpServers" to .mcp.json or ~/.hierieschat/mcp.json, or: h-chat add "npx claude-code-templates@latest --mcp filesystem/filesystem-access"')); return; }
      for (const [name, cfg] of servers) line('  ' + c.accent(name.padEnd(20)) + c.grey(truncate(`${cfg.command} ${cfg.args.join(' ')}`, cols() - 40)));
      line(c.grey('\n  Servers start when the model first calls one of their tools (mcp__<server>__<tool>).'));
      return;
    }
    case '/config':
      line(c.grey('  Settings files: ') + (settings._sources.length ? settings._sources.map((s) => c.light(s)).join(c.grey(', ')) : c.grey(`none yet (${USER_SETTINGS})`)));
      for (const l of JSON.stringify(maskSecrets(settings), null, 2).split('\n')) line('     ' + c.grey(l));
      return;
    case '/status':
      line(c.grey('  ') + `provider ${c.light(session.provider.name)} · model ${c.light(session.model)} · thinking ${session.thinking ? 'on' : 'off'}${session.autoThinking ? ' (auto)' : ''} · ` +
        `${session.messages.length - 1} messages · ${contextLabel()} · max ${fmtK(session.maxTokens)} tokens/reply` +
        (session.provider.rpm ? ` · ${requestsLastMinute(session.provider)}/${session.provider.rpm} requests this minute` : '') +
        ` · ${session.skills.size} skills · ${session.memory.length} memory files · mode ` + modeBadge(session.permissions.mode));
      return;
    case '/stats': {
      const t = session.totals;
      if (!t?.requests) { line(c.grey('  No model replies yet in this session.')); return; }
      const cachePct = t.inTokens ? Math.round((t.cachedTokens / t.inTokens) * 100) : 0;
      const ttft = avgTtftMs(t), tps = avgTokensPerSec(t);
      const rows = [
        `${t.turns} turn${t.turns === 1 ? '' : 's'} · ${t.requests} model replies`,
        `tokens ↑ ${fmtK(t.inTokens)} ↓ ${fmtK(t.outTokens)} · cached input ${fmtK(t.cachedTokens)} (${cachePct}%)`,
        `first token after ${ttft == null ? 'n/a' : (ttft / 1000).toFixed(1) + 's'} on average · ${tps == null ? 'n/a' : tps + ' tokens/s'} while writing`,
        `${t.retries} retr${t.retries === 1 ? 'y' : 'ies'} · ${t.fallbacks} fallback${t.fallbacks === 1 ? '' : 's'}` +
          (session.settings.fallbackModel ? ` (fallback model ${session.settings.fallbackModel})` : ' (no fallbackModel set)') +
          (t.textToolCalls ? ` · ${t.textToolCalls} tool call${t.textToolCalls === 1 ? '' : 's'} recovered from text` : ''),
      ];
      rows.forEach((r) => line('  ' + r));
      return;
    }
    case '/agents': {
      const all = listAgents(session);
      if (!all.length) line(c.grey('  No Cavalry or Infantry sent in this session yet. The model sends them when work splits into parts.'));
      for (const a of all) {
        const depth = all.find((x) => x.id === a.parentId) ? 1 : 0;
        const mark = a.state === 'done' ? c.green('✓') : a.state === 'failed' ? c.red('✗') : a.state === 'stopped' ? c.light('■') : c.accent('…');
        line(`  ${'  '.repeat(depth)}${mark} ${c.bold(a.rank === 'cavalry' ? 'Cavalry' : 'Infantry')} ${a.description}` +
          c.grey(` · ${a.state}${a.stats ? ` · ${a.stats.requests} requests` : ''}${a.changedFiles.length ? ` · changed ${a.changedFiles.join(', ')}` : ''}`));
      }
      const q = queueState(session.provider, session.provider?.apiKey ?? null);
      if (q.rpm) line(c.grey(`\n  Requests this minute: ${q.used} of ${q.rpm} (main ${q.byWho.main}, Cavalry ${q.byWho.cavalry}, Infantry ${q.byWho.infantry})${q.waiting.length ? ` · ${q.waiting.length} waiting` : ''}`));
      line(c.grey('\n  Agent types: ') + [...(session.agentTypes?.values() ?? [])].map((t) => `${t.name} (${t.rank}${t.access ? `, ${t.access}` : ''})`).join(', '));
      line(c.grey(`  Add your own in ${path.join(projectDir(session.cwd), 'agents')}/<name>.md`));
      return;
    }
    case '/update': {
      line(c.grey('  Updating HieriesChat…'));
      const r = await performUpdate(here, { onStep: (m) => line(c.grey('  ' + m)) });
      for (const w of r.warnings) line(c.light('  ' + w));
      if (!r.ok) { line(c.red('  ' + r.error)); if (r.hint) line(c.grey(`  Try: ${r.hint}`)); return; }
      if (!r.changed) { line(c.green(`  You already have the latest version (${r.from}).`)); return; }
      updateAvailable = false;
      line(c.green(`  Updated ${r.from} → ${r.to}.`) + ' Exit and start h-chat again (' + c.accent('h-chat resume') + ' continues this chat).');
      return;
    }
    case '/exit': case '/quit':
      exit();
      return;
    default: {
      const expanded = expandSlash(session, input);
      if (expanded) {
        if (expanded.kind === 'skill') line(c.grey(`  Using skill ${name.slice(1)}`));
        return expanded.text;
      }
      line(c.red(`  Unknown command ${name}.`) + c.grey(' Type /help for the list.'));
    }
  }
}

// ── Main loop ───────────────────────────────────────────────────────────────
let atPrompt = false;
let firstLine = true; // on the first line of a message ("/command" runs only from there)
const NO_SUGGESTIONS = { hide() {}, clear() {}, refresh() {}, capture: null, takeNewline: () => false, insert() {} };
const suggestions = TUI ? NO_SUGGESTIONS : attachSuggestions(rl, {
  getItems: suggestionItems,
  isActive: () => atPrompt && !busy && !asking,
  isFirstLine: () => firstLine,
  onShiftTab: cycleMode,
  onPaste,
  onClipboard,
  // Esc twice on an empty prompt: undo the agent's file changes (pick how far back).
  onDoubleEscape: () => (listTurns(session).length ? '/rewind' : null),
  getCwd: () => session.cwd, // "@" lists this folder's files and folders
  // Under the input: the bar carries on to a meta row (mode · model · provider · context), then key hints.
  footer: () => promptFooter({
    mode: session.permissions.mode, model: session.model, provider: session.provider?.name ?? session.provider?.id,
    context: session.contextTokens ? contextLabel() : '', note: promptNote,
  }),
});
if (TUI) selectMenu = (o) => tui.select(o); // choose() then uses the full-screen dialog
if (suggestions.capture) {
  selectMenu = createSelect({ capture: suggestions.capture, onInterrupt: interrupt });
  typeahead = createTypeahead({ capture: suggestions.capture, onInterrupt: interrupt, onBtw: startAside, getItems: suggestionItems });
}
// Ask the terminal to report Shift+Enter as its own key (xterm modifyOtherKeys) and to mark pastes
// (bracketed paste), so a pasted path or block of text arrives as one piece. Ignored where unsupported.
if (process.stdout.isTTY && !TUI) {
  out('\x1b[>4;1m\x1b[?2004h');
  process.on('exit', () => process.stdout.write('\x1b[>4m\x1b[?2004l'));
}

/** Screen rows the last message took at the prompt (it wraps and can span several lines). */
let lastInputRows = 1;

/** Read one message. initial: text typed during the last reply and not sent (it is put back). */
async function readInput(initial = '') {
  if (tui) return tui.readInput(initial);
  let text = '';
  let prompt = PROMPT();
  const earlier = initial ? initial.split('\n') : [];
  let prefill = earlier.pop() ?? '';
  const rowsOf = (p, s) => inputRows(width(p), s, s.length, termCols()).rows;
  lastInputRows = 0;
  if (earlier.length) {
    earlier.forEach((l, i) => { const p = PROMPT(); line(p + l); lastInputRows += rowsOf(p, l); });
    text = earlier.join('\n') + '\n';
    prompt = PROMPT();
  }
  for (;;) {
    atPrompt = true;
    firstLine = !text;
    let part;
    suggestions.takeNewline(); // forget a Shift+Enter pressed in a question since the last line
    try {
      const answer = rl.question(prompt);
      // Keys typed in the moment between two lines are already in rl.line, but question() put the
      // cursor at its start: move it to the end so the next keys follow them.
      if (rl.line) rl.write(null, { ctrl: true, name: 'e' });
      if (prefill) { rl.write(prefill); prefill = ''; }
      suggestions.refresh(); // draw the frame and status line under the prompt
      part = await answer;
    } finally { atPrompt = false; suggestions.clear(); }
    lastInputRows += rowsOf(prompt, part ?? '');
    // Shift+Enter, or "\" at the end of the line: keep writing the same message on a new line.
    if (suggestions.takeNewline()) { text += part + '\n'; prompt = PROMPT(); continue; }
    if (part.endsWith('\\')) { text += part.slice(0, -1) + '\n'; prompt = PROMPT(); continue; }
    return text + part;
  }
}

/** One dim line after each answer, MiMoCode style: "▣ Auto · model · 4.2s · ↑ 12k ↓ 800 tokens · …". */
function footer(stats) {
  const secs = stats.ms >= 60_000 ? `${Math.floor(stats.ms / 60_000)}m ${Math.round((stats.ms % 60_000) / 1000)}s` : `${(stats.ms / 1000).toFixed(1)}s`;
  const parts = [session.model, `${stats.interrupted ? 'stopped after ' : ''}${secs}`];
  if (stats.inTokens || stats.outTokens) parts.push(`↑ ${fmtK(stats.inTokens)} ↓ ${fmtK(stats.outTokens)} tokens` + (stats.cachedTokens ? ` (${fmtK(stats.cachedTokens)} cached)` : ''));
  parts.push(`${stats.requests} request${stats.requests === 1 ? '' : 's'}`);
  const tps = avgTokensPerSec(stats);
  if (tps != null) parts.push(`${tps} tok/s`);
  if (stats.fallback) parts.push(`fallback ${stats.fallback}`);
  const p = session.provider;
  let rpm = '';
  if (p.rpm) {
    const used = requestsLastMinute(p);
    if (used >= p.rpm * 0.5) rpm = c.grey(' · ') + (used >= p.rpm * 0.8 ? c.red(`${used}/${p.rpm} req/min`) : c.grey(`${used}/${p.rpm} req/min`));
  }
  const mode = session.permissions.mode;
  line('  ' + modeColor(mode)('▣') + ' ' + c.light(modeName(mode)) + c.grey(' · ' + parts.join(' · ')) + rpm);
}

// ── Notices above the input ─────────────────────────────────────────────────
const installedAtStart = installedState(here);
let updateAvailable = false;
const UPDATE_RECHECK_MS = 30 * 60_000;
if (settings.autoUpdateCheck !== false && !process.env.HIERIES_NO_UPDATE_CHECK) {
  const cacheFile = path.join(HOME, 'update-check.json');
  const recheck = () => checkForUpdate(here, cacheFile, { maxAgeMs: UPDATE_RECHECK_MS }).then((v) => { if (v === true) updateAvailable = true; }, () => {});
  checkForUpdate(here, cacheFile).then((v) => { updateAvailable = v === true; }, () => {});
  setInterval(() => { if (!updateAvailable) recheck(); }, UPDATE_RECHECK_MS).unref();
}

/** The right-aligned notice over the input, or ''. */
function notice() {
  if (changedSince(here, installedAtStart)) {
    return c.green(`✔ Updated to v${installedState(here).version}`) + c.grey(' · exit and start h-chat again (h-chat resume continues this chat)');
  }
  if (updateAvailable) return c.accent('Update available') + c.grey(' · exit and run h-chat update, then start h-chat again');
  return '';
}

let ideSelection = opts.file ? { file: opts.file, lines: opts.lines } : null;

async function runPrompt(text, images = []) {
  const { content, notes } = prepareInput(session, text, ideSelection ?? {});
  ideSelection = null; // only for the first prompt
  if (images.length && !supportsVision(session.provider, session.model, settings)) {
    notes.push(`${session.model} can't read images: it is only told that ${images.length === 1 ? 'an image was' : `${images.length} images were`} attached. Use a vision model (/model) to send them.`);
  }
  for (const n of notes) line(c.grey('  ⧉ ' + n));
  if (notes.length) line();
  busy = true;
  controller = new AbortController();
  const r = createRenderer();
  typeahead?.start(); // type, queue messages and ask /btw while the reply runs
  const forced = new Promise((resolve) => { forceStop = () => { forceStop = null; resolve(null); }; });
  let live = true; // false once the turn is abandoned: it must not draw on the screen any more
  const io = {
    ask, select: selectMenu ? select : undefined,
    askQuestions: createAskQuestions({ select: selectMenu ? select : undefined, ask }),
    emit: (e) => { if (live) r.emit(e); }, pause: () => { if (live) r.pause(); }, resume: (l) => { if (live) r.resume(l); },
  };
  try {
    const turn = runTurn(session, images.length ? { text: content, images } : content, io, controller.signal);
    turn.catch(() => {}); // if it is abandoned, a late failure must not crash the app
    const stats = await Promise.race([turn, forced]);
    if (stats === null) {
      // The stop wasn't honoured in time: leave that turn behind (it can no longer touch the conversation).
      live = false;
      abandonTurn(session);
      r.stop();
      r.pause();
      aside?.ctl.abort();
    } else if (!stats.blocked) footer(stats);
  } catch (e) {
    r.stop();
    line(c.red('  Error: ') + c.red(String(e.message).slice(0, 800)));
  } finally {
    forceStop = null;
    controller = null;
    if (aside && !aside.a.done) await aside.promise; // the side question is still answering (Esc stops it)
    typeahead?.stop();
    busy = false;
  }
  if (aside) { printAside(aside.a); typeahead?.setAside(null); aside = null; }
}

/** The next message from the queue: one queued command, or every queued message up to the next command, joined. */
function nextQueued() {
  const q = tui ? tui.queue : typeahead.queue;
  if (q[0].startsWith('/')) return q.shift();
  const n = q.findIndex((m) => m.startsWith('/'));
  return q.splice(0, n === -1 ? q.length : n).join('\n\n');
}

/** Start full-screen mode: it shows the home screen until the first message, then the session. */
function startTui(getTip) {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const short = (p) => (home && p.toLowerCase().startsWith(home.toLowerCase()) ? '~' + p.slice(home.length) : p);
  let files = [], filesAt = 0;
  const t = createTui({
    getState: () => {
      if (Date.now() - filesAt > 500) { // the changed-files list, at most twice a second
        filesAt = Date.now();
        files = [...new Set(listTurns(session).flatMap((x) => x.files))];
      }
      return {
        mode: session.permissions.mode, model: session.model, provider: session.provider?.name ?? session.provider?.id,
        busy, contextTokens: session.contextTokens, contextWindow: session.contextWindow, todos: session.todos,
        files, cwd: short(session.cwd), version: VERSION, note: promptNote, tip: getTip(),
      };
    },
    getItems: suggestionItems,
    getCwd: () => session.cwd,
    onInterrupt: () => { if (busy) interrupt(); },
    onExit: exit,
    onShiftTab: cycleMode,
    onDoubleEscape: () => (listTurns(session).length ? '/rewind' : null),
    onPaste,
    onClipboard,
  });
  t.start();
  return t;
}

async function main() {
  const saved = listSessions(session.cwd);
  if (flagContinue && saved.length && !opts.model) {
    try { setModel(session, loadSession(session.cwd, saved[0].id).model || session.modelSpec); } catch { /* keep current */ }
  }
  await loadModelInfo();
  let homeTip = TIPS[Math.floor(Math.random() * TIPS.length)];
  if (TUI) { tui = startTui(() => homeTip); }
  else { console.clear(); showHeader(); }
  const startWarnings = [...warnings, ...await startSession(session)];
  for (const w of startWarnings) line(c.light('  ⚠ ' + w));
  if (tui && startWarnings.length) homeTip = startWarnings[0];

  if (flagContinue) {
    if (saved.length) resumeSession(saved[0].id);
    else line(c.grey('  No earlier conversation in this folder; starting a new one.\n'));
  } else if (flagResume && opts.session) {
    if (resumeById(opts.session)) await loadModelInfo();
    else line(c.grey('  Starting a new conversation instead.\n'));
  } else if (flagResume) {
    if (await pickSession()) await loadModelInfo();
    line();
  } else if (saved.length && tui) {
    const title = String(saved[0].title).replace(/<system-note>[\s\S]*?(<\/system-note>|$)/g, '').trim() || 'your last conversation';
    homeTip = `Last: ${truncate(title, 40)} (${ago(saved[0].updated)}) · /resume to continue it`;
  } else if (saved.length) {
    line('  ' + c.grey('●') + ' ' + c.light('Last') + '  ' + c.light(truncate(saved[0].title, 50)) + c.grey(` · ${ago(saved[0].updated)} · `) + c.accent('/resume') + c.grey(' to continue'));
    line();
  }

  // A prompt given on the command line (h-chat "fix the tests") runs first.
  let pending = opts.positional.join(' ').trim() || null;
  if (tui && (pending || session.messages.some((m) => m.role === 'user'))) {
    tui.setTitle(String(pending ?? session.messages.find((m) => m.role === 'user')?.content ?? '').split('\n')[0].slice(0, 120));
    tui.showSession();
  }

  for (;;) {
    let input;
    if (pending) { input = pending; pending = null; userEcho(input, session.permissions.mode); }
    else if ((tui ? tui.queue : typeahead?.queue)?.length) { input = nextQueued(); userEcho(input, session.permissions.mode); }
    else if (tui) {
      pasted = [];
      promptNote = '';
      input = await readInput();
      if (!input.trim()) continue;
      userEcho(input.trim(), session.permissions.mode);
    } else {
      const n = notice();
      if (n) line(rightAligned(n));
      line(promptBar(session.permissions.mode, true)); // the padding row at the top of the input
      pasted = [];
      promptNote = '';
      try { input = await readInput(typeahead?.takeDraft() ?? ''); } catch { exit(); }
      const t = input.trim();
      // Replace the input frame (and the notice over it) with the message on a shaded bar, like a
      // transcript. The input may have wrapped over several rows; when it is taller than the screen
      // it stays as typed.
      const rows = lastInputRows + 1 + (n ? 1 : 0);
      const fits = rows < (process.stdout.rows || 24);
      if (fits) out(`\x1b[${rows}A\r\x1b[J`);
      if (!t) { if (!fits) line(); continue; }
      if (fits) userEcho(t, session.permissions.mode);
    }
    // Chips from pastes ([Image #1], [Pasted text #2 +40 lines]) become their content.
    if (pasted.length && (await prepareDroppedFiles(pasted)) && !session.readRoots.includes(UPLOADS_DIR)) session.readRoots = [...session.readRoots, UPLOADS_DIR];
    const chips = pasted.length ? expandChips(input, pasted, session.cwd) : null;
    pasted = [];
    if (chips) input = chips.text;
    const images = chips?.images ?? [];
    const trimmed = input.trim();
    if (!trimmed) continue;
    line();
    for (const note of chips?.notes ?? []) line(c.grey('  ⧉ ' + note));

    let prompt = input;
    if (trimmed.startsWith('/') || trimmed === '?') {
      prompt = await command(trimmed);
      if (!prompt) { line(); continue; }
      line();
    }
    const isInit = /^\/init\b/i.test(trimmed);
    await runPrompt(prompt, images);
    if (isInit) { refreshSystemPrompt(session); line(c.grey(`  Memory reloaded (${session.memory.length} file${session.memory.length === 1 ? '' : 's'})`)); }
    line();
  }
}

main();
