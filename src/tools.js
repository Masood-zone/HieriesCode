// Tool definitions (sent to the model) and their local implementations.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import axios from 'axios';
import { c, box, truncate, line, cols, planRows } from './ui.js';
import { previewRows, questionText } from './approval.js';
import { renderSkill } from './skills.js';
import { decide, READ_TOOLS, WRITE_TOOLS, planModeBlock, explainCommand } from './permissions.js';
import { HOME } from './config.js';
import { recordBefore, recordAfter, recordMove } from './checkpoint.js';
import { claimBlock } from './claims.js';
import { commandEnv } from './auth.js';
import { IMAGES_DIR } from './attachments.js';
import { renderPage, reportText, DEFAULT_WIDTHS, NOT_AVAILABLE } from './renderpage.js';

const SKIP_DIRS = new Set(['node_modules', '.git', '.pnpm-store', 'dist', 'build', '.next']);
const MAX_OUTPUT = 20_000;
const isWin = process.platform === 'win32';

// ── Schemas sent to the model ───────────────────────────────────────────────
const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

export const toolSchemas = [
  fn('read_file', 'Read a text file in the project. Returns numbered lines. Use offset/limit for large files.', {
    path: { type: 'string', description: 'File path, relative to the project root.' },
    offset: { type: 'integer', description: 'First line to read (1-based). Optional.' },
    limit: { type: 'integer', description: 'Number of lines to read. Optional, default 2000.' },
  }, ['path']),
  fn('list_dir', 'List files and folders in a directory of the project. With depth > 1 it shows a tree, which is the quickest way to see how a project is organized.', {
    path: { type: 'string', description: 'Directory path relative to the project root. Default ".".' },
    depth: { type: 'integer', description: 'How many levels to show, 1-6. Default 1. Use 3-4 to survey a project\'s structure.' },
  }),
  fn('search', 'Search file contents in the project with a regular expression. Returns file:line: text matches.', {
    pattern: { type: 'string', description: 'JavaScript regular expression.' },
    path: { type: 'string', description: 'Directory or file to search. Default ".".' },
    glob: { type: 'string', description: 'Only search files whose name matches, e.g. "*.js". Optional.' },
  }, ['pattern']),
  fn('write_file', 'Create a new file or completely overwrite an existing one. Prefer edit_file for changes to existing files.', {
    path: { type: 'string', description: 'File path relative to the project root.' },
    content: { type: 'string', description: 'The full file content.' },
  }, ['path', 'content']),
  fn('append_file', 'Add text to the end of an existing file. Use this to write a large file in several parts after write_file created the first part.', {
    path: { type: 'string', description: 'File path relative to the project root.' },
    content: { type: 'string', description: 'Text to add to the end of the file.' },
  }, ['path', 'content']),
  fn('edit_file', 'Change an existing file by replacing text. Read the file first. Give old_text/new_text for one change, or `edits` for several changes to the same file in one call (applied in order, all or nothing). old_text must match exactly once unless replace_all is true.', {
    path: { type: 'string', description: 'File path relative to the project root.' },
    old_text: { type: 'string', description: 'Exact text to replace. Must be unique in the file unless replace_all is true.' },
    new_text: { type: 'string', description: 'Replacement text.' },
    replace_all: { type: 'boolean', description: 'Replace every occurrence of old_text. Optional, default false.' },
    edits: {
      type: 'array',
      description: 'Several changes to this file, applied in order. Use instead of old_text/new_text.',
      items: {
        type: 'object',
        properties: { old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } },
        required: ['old_text', 'new_text'],
      },
    },
  }, ['path']),
  fn('move_file', 'Move or rename a file or folder inside the project (creates missing parent folders, never overwrites). Returns the files that still reference the old path so you can fix their imports with edit_file.', {
    from: { type: 'string', description: 'Current path, relative to the project root.' },
    to: { type: 'string', description: 'New path, relative to the project root.' },
  }, ['from', 'to']),
  fn('run_command', `Run a shell command in the project folder (${isWin ? 'Windows PowerShell' : 'bash'}). Returns stdout, stderr and exit code. 2 minute timeout.`, {
    command: { type: 'string', description: 'The command to run.' },
  }, ['command']),
  fn('web_fetch', 'Fetch a web page or API URL and return its text (HTML is converted to plain text). Use for documentation, references, or checking a URL.', {
    url: { type: 'string', description: 'Full http(s) URL.' },
  }, ['url']),
  fn('render_page', 'Open a web page in a real browser and look at it: screenshots at several widths (you see them as images) plus console errors, failed requests, horizontal overflow and an accessibility quick-scan. Use it after building or changing UI, then fix what you see and render again. Read-only. Needs Playwright; if it is missing the tool says so.', {
    target: { type: 'string', description: 'An HTML file in the project (served from the project root, so relative links work) or an http(s) URL such as a running dev server.' },
    widths: { type: 'array', items: { type: 'integer' }, description: 'Viewport widths in px. Default [375, 768, 1280].' },
    full_page: { type: 'boolean', description: 'Capture the whole scrolling page instead of the first screen. Default false.' },
  }, ['target']),
  fn('web_search', 'Search the web. Returns titles, URLs and snippets. Follow up with web_fetch to read a result.', {
    query: { type: 'string', description: 'Search query.' },
    max_results: { type: 'integer', description: 'Number of results, 1-10. Default 8.' },
  }, ['query']),
  fn('todo_write', 'Create or update your task list for the current work. Send the WHOLE list every time. Use it for any task with 3+ steps: plan first, keep exactly one item in_progress, mark items completed as soon as they are done.', {
    todos: {
      type: 'array',
      description: 'The full task list.',
      items: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'What to do, in imperative form.' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
        },
        required: ['content', 'status'],
      },
    },
  }, ['todos']),
  fn('use_skill', 'Load a skill (an expert playbook) by name. Its instructions are returned; follow them. Call this before starting a task that matches a listed skill.', {
    name: { type: 'string', description: 'Skill name from the Skills list.' },
  }, ['name']),
  fn('send_cavalry', 'Send a Cavalry general to lead a large objective with several parts (a feature across many files, a refactor, a migration). ' +
    'It works in its own context: it plans, sends Infantry soldiers, edits files itself, checks the work and returns only a report. ' +
    'Use it when the objective would otherwise fill your context or needs several soldiers coordinated. Several send_cavalry calls in one reply run at the same time; give them objectives that touch different files.', {
    description: { type: 'string', description: 'A 3-6 word label for the objective.' },
    objective: { type: 'string', description: 'The objective with all the context the general needs: the goal, relevant paths, constraints, and what "done" means.' },
    type: { type: 'string', description: 'Optional: a Cavalry type from the "Your forces" list in the system prompt. Default: cavalry.' },
  }, ['description', 'objective']),
  fn('send_infantry', 'Send an Infantry soldier to carry out one concrete task in its own context; it returns only a short report. ' +
    'access "read": a scout explores and answers a question (where is X handled, how does Y work), so the details don\'t fill your context. ' +
    'access "write": the soldier changes the files listed in files (and may create files inside listed folders), and nothing else. Two soldiers never own the same file. ' +
    'Several send_infantry calls in one reply run at the same time: use that for independent pieces of work.', {
    description: { type: 'string', description: 'A 3-6 word label for the task.' },
    prompt: { type: 'string', description: 'The task with all the context the soldier needs, and what its report should contain.' },
    access: { type: 'string', enum: ['read', 'write'], description: 'read (explore and report) or write (change the files given). Default read.' },
    files: { type: 'array', items: { type: 'string' }, description: 'With access "write": the files (or folders) this soldier owns and may change, relative to the project root.' },
    type: { type: 'string', description: 'Optional: an Infantry type from the "Your forces" list in the system prompt.' },
  }, ['description', 'prompt']),
  fn('exit_plan_mode', 'Only in plan mode. Present your finished implementation plan to the user for approval. ' +
    'Call it once you have explored enough to know exactly what to change. If they approve, the mode switches and you implement the plan; ' +
    'if they ask for changes, revise the plan and call it again. Do not ask for approval in plain text instead.', {
    plan: { type: 'string', description: 'The plan in Markdown: a short title (# heading), the goal, the files to change and how, the steps in order, and how you will verify the result. Concise.' },
  }, ['plan']),
  fn('ask_user', 'Ask the user 1-4 multiple-choice questions and WAIT for their answers. Use it whenever a real choice or missing requirement blocks you (which approach, which library, what scope), instead of asking in plain text or guessing. ' +
    'Each question has a short header (max 12 chars), 2-4 options with a label and optional description, and multiSelect for choices that can combine. The user can always type their own answer, so never add an "Other" option yourself. Put your recommended option first. Do not use it for yes/no approval of a plan (use exit_plan_mode) or for things you can find out yourself.', {
    questions: {
      type: 'array', minItems: 1, maxItems: 4,
      description: '1-4 questions.',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The full question, ending with a question mark.' },
          header: { type: 'string', description: 'A very short label, max 12 characters (e.g. "Library").' },
          multiSelect: { type: 'boolean', description: 'true if several options may be chosen.' },
          options: {
            type: 'array', minItems: 2, maxItems: 4,
            items: { type: 'object', properties: { label: { type: 'string', description: 'Short choice text (1-5 words).' }, description: { type: 'string', description: 'What this choice means or implies.' } }, required: ['label'] },
          },
        },
        required: ['question', 'header', 'multiSelect', 'options'],
      },
    },
  }, ['questions']),
];

/** Tools that only work in one permission mode. They are always offered (a tool list that never
 *  changes keeps the provider's prompt cache valid) and refused in other modes by runTool. */
const MODE_ONLY = { exit_plan_mode: 'plan' };

// ── Helpers ─────────────────────────────────────────────────────────────────
class ToolError extends Error {}

const inside = (root, full) => {
  const r = path.relative(root, full);
  return !r.startsWith('..') && !path.isAbsolute(r);
};

const ultra = (ctx) => ctx.permissions?.mode === 'ultracode';

/**
 * Resolve a path inside the project. readRoots: extra folders allowed for READ tools (skill folders).
 * any: UltraCode mode, where every path on disk is allowed.
 */
function resolveSafe(cwd, p = '.', readRoots = [], any = false) {
  const full = path.resolve(cwd, p);
  if (any || inside(cwd, full)) return full;
  if (readRoots.some((r) => inside(r, full))) return full;
  throw new ToolError(`Refused: ${p} is outside the project folder.`);
}

function guardSecret(full, any = false) {
  if (any) return;
  const base = path.basename(full).toLowerCase();
  if (base === '.env' || base.startsWith('.env.')) throw new ToolError('Refused: .env files hold secrets and are off limits.');
}

const rel = (cwd, full) => path.relative(cwd, full) || '.';

function globToRegex(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

async function* walk(dir) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) yield* walk(full); }
    else if (e.isFile()) yield full;
  }
}

/** Indented tree of a folder, `levels` deep, skipping dependency/build folders. */
async function tree(root, levels, limit = 400) {
  const rows = [];
  let more = false;
  const visit = async (dir, depth, indent) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (rows.length >= limit) { more = true; return; }
      if (e.isDirectory()) {
        const skip = SKIP_DIRS.has(e.name) || e.name === 'generated';
        rows.push(`${indent}${e.name}/${skip ? '  (contents not shown)' : ''}`);
        if (!skip && depth < levels) await visit(path.join(dir, e.name), depth + 1, indent + '  ');
      } else rows.push(indent + e.name);
    }
  };
  await visit(root, 1, '');
  return { rows, more };
}

/**
 * Lines that still point at a moved file or folder: code imports that resolve to the old path
 * (relative or alias like "@/lib/x"), and configs/docs that spell out the old path.
 */
async function findReferences(cwd, oldFull, isDir, newFull) {
  const CODE = /\.(tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte)$/i;
  const TEXT = /\.(json|md|ya?ml|toml|prisma|html)$/i;
  const posix = (p) => p.replace(/\\/g, '/');
  const strip = (p) => p.replace(/\.(tsx?|jsx?|mjs|cjs|mts|cts)$/, '').replace(/\/index$/, '');
  const oldRel = posix(rel(cwd, oldFull));
  const oldNoExt = isDir ? oldRel : strip(oldRel);
  const hitsPath = (target) => target === oldNoExt || target.startsWith(oldNoExt + '/');
  // For configs and docs: the old path from its package folder down (e.g. "lib/prisma.ts").
  const tail = oldRel.split('/').slice(-2).join('/');
  const tailRe = new RegExp(`(^|[\\s"'\`(/])${tail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[\\s"'\`),:])`);
  const spec = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+|export\s+\*\s+from\s+)['"]([^'"]+)['"]/g;
  const hits = [];
  for await (const f of walk(cwd)) {
    if (hits.length >= 60) break;
    if (f === newFull || inside(newFull, f)) continue;
    const pf = posix(rel(cwd, f));
    if (/(^|\/)generated\//.test(pf)) continue;
    const isCode = CODE.test(f);
    if (!isCode && !TEXT.test(f)) continue;
    const base = path.basename(f).toLowerCase();
    if (/lock\.(json|ya?ml)$/.test(base) || base === 'skills-lock.json') continue;
    let text;
    try { if ((await fs.stat(f)).size > 1_000_000) continue; text = await fs.readFile(f, 'utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < 60; i++) {
      const l = lines[i];
      let match = false;
      if (isCode) {
        for (const m of l.matchAll(spec)) {
          const sp = m[1];
          if (sp.startsWith('.')) {
            if (hitsPath(strip(posix(path.relative(cwd, path.resolve(path.dirname(f), sp)))))) match = true;
          } else {
            // Alias imports such as "@/lib/x" or "~/lib/x": compare the path after the alias.
            const after = strip(sp.replace(/^[@~#]\//, ''));
            if (after.includes('/') && (oldNoExt === after || oldNoExt.endsWith('/' + after) || oldNoExt.includes('/' + after + '/'))) match = true;
          }
        }
      } else if (tailRe.test(l)) match = true;
      if (match) hits.push(`${pf}:${i + 1}: ${truncate(l.trim(), 160)}`);
    }
  }
  return hits;
}

/** Relative imports ("./x", "../y") in a moved file or folder: they break when it changes depth. */
async function relativeImports(cwd, full, isDir) {
  const files = isDir ? walk(full) : [full];
  const hits = [];
  for await (const f of files) {
    if (!/\.(tsx?|jsx?|mjs|cjs|mts|cts)$/i.test(f)) continue;
    let text;
    try { text = await fs.readFile(f, 'utf8'); } catch { continue; }
    text.split(/\r?\n/).forEach((l, i) => {
      if (hits.length < 40 && /(from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]\.\.?\//.test(l)) hits.push(`${rel(cwd, f)}:${i + 1}: ${truncate(l.trim(), 160)}`);
    });
  }
  return hits;
}

const cap = (s) => (s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n… [truncated ${s.length - MAX_OUTPUT} chars]` : s);

/**
 * Number lines from `start` (1-based) for read_file, stopping at whole lines once the output would
 * pass MAX_OUTPUT characters, so the model always knows exactly where to read on. A single line longer
 * than the budget is shortened rather than skipped. Returns { body, count }.
 */
export function numberedLines(all, start, limit, budget = MAX_OUTPUT) {
  const out = [];
  let size = 0;
  for (let i = start - 1; i < all.length && out.length < limit; i++) {
    let l = all[i];
    const room = budget - size - 7;
    if (l.length > room) {
      if (out.length) break;
      l = l.slice(0, Math.max(0, room - 40)) + ` … [line cut, ${all[i].length} chars]`;
    }
    const row = `${String(i + 1).padStart(5)}\t${l}`;
    out.push(row);
    size += row.length + 1;
  }
  return { body: out.join('\n'), count: out.length };
}

/** Character bigrams of a trimmed line, for a cheap similarity score. */
const bigrams = (l) => {
  const t = l.trim().replace(/\s+/g, ' ');
  const out = new Map();
  for (let i = 0; i < t.length - 1; i++) { const b = t.slice(i, i + 2); out.set(b, (out.get(b) ?? 0) + 1); }
  return out;
};
const similarity = (a, b) => {
  if (!a.size || !b.size) return 0;
  let common = 0, na = 0, nb = 0;
  for (const [k, v] of a) { na += v; common += Math.min(v, b.get(k) ?? 0); }
  for (const v of b.values()) nb += v;
  return (2 * common) / (na + nb);
};

/**
 * Where old_text probably meant to point: the file lines most like its first lines, with line
 * numbers, so the model can copy the real text instead of re-reading the whole file. '' if nothing
 * is close.
 */
export function closestLines(text, oldT, context = 2) {
  const lines = text.split('\n');
  const want = oldT.split('\n').filter((l) => l.trim()).slice(0, 3);
  if (!want.length || lines.length > 50_000) return '';
  const wantGrams = want.map(bigrams);
  let best = -1, bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    let score = 0;
    for (let j = 0; j < wantGrams.length && i + j < lines.length; j++) score += similarity(wantGrams[j], bigrams(lines[i + j]));
    score /= wantGrams.length;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  if (best < 0 || bestScore < 0.5) return '';
  const from = Math.max(0, best - context), to = Math.min(lines.length, best + want.length + context);
  const shown = lines.slice(from, to).map((l, k) => `${String(from + k + 1).padStart(5)}\t${l}`).join('\n');
  return `\nThe closest text in the file is at line ${best + 1}:\n${shown}`;
}

/**
 * Replace oldT with newT in text. Exact match first; if that finds nothing, match line by line
 * ignoring indentation and trailing spaces (a common slip for smaller models), and re-indent the
 * replacement to the file's indentation. Returns { text, startLine, count, added, removed,
 * oldShown, newShown, fuzzy } or { error }.
 */
export function applyEdit(text, oldT, newT, all = false) {
  if (!oldT) return { error: 'old_text is empty. Give the exact text to replace.' };
  const first = text.indexOf(oldT);
  if (first !== -1) {
    const count = text.split(oldT).length - 1;
    if (count > 1 && !all) return { error: `old_text matches ${count} times. Include more surrounding text to make it unique, or set replace_all.` };
    return {
      text: all ? text.split(oldT).join(newT) : text.slice(0, first) + newT + text.slice(first + oldT.length),
      startLine: text.slice(0, first).split('\n').length, count,
      added: newT.split('\n').length * count, removed: oldT.split('\n').length * count,
      oldShown: oldT, newShown: newT, fuzzy: false,
    };
  }
  // Fuzzy: compare trimmed lines.
  const lines = text.split('\n');
  const want = oldT.replace(/\n+$/, '').split('\n');
  const norm = (l) => l.trim();
  if (!want.some((l) => norm(l))) return { error: 'old_text was not found in the file. Read the file again and copy the text exactly.' };
  const hits = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length && ok; j++) ok = norm(lines[i + j]) === norm(want[j]);
    if (ok) hits.push(i);
  }
  if (!hits.length) {
    const near = closestLines(text, oldT);
    return { error: `old_text was not found in the file.${near ? `${near}\nCopy the text exactly from these lines (or read the file again).` : ' Read the file again and copy the text exactly.'}` };
  }
  if (hits.length > 1) return { error: `old_text was not found exactly, and matches ${hits.length} places when indentation is ignored. Read the file again and copy the text exactly.` };
  const at = hits[0];
  const indentOf = (l) => /^[ \t]*/.exec(l)[0];
  const fileIndent = indentOf(lines[at]);
  const oldIndent = indentOf(want[0]);
  const reindent = (l) => (l.startsWith(oldIndent) ? fileIndent + l.slice(oldIndent.length) : l);
  const newLines = newT === '' ? [] : newT.replace(/\n+$/, '').split('\n').map((l, j) => (j === 0 && !l.startsWith(oldIndent) ? fileIndent + l.trimStart() : reindent(l)));
  const oldShown = lines.slice(at, at + want.length).join('\n');
  const out = [...lines.slice(0, at), ...newLines, ...lines.slice(at + want.length)];
  return {
    text: out.join('\n'), startLine: at + 1, count: 1, added: newLines.length, removed: want.length,
    oldShown, newShown: newLines.join('\n'), fuzzy: true,
  };
}

// ── ripgrep ─────────────────────────────────────────────────────────────────
let rgAvailable; // undefined = not checked yet
function hasRipgrep() {
  if (rgAvailable === undefined) {
    if (process.env.HIERIES_NO_RIPGREP) rgAvailable = false;
    else {
      try { rgAvailable = spawnSync('rg', ['--version'], { windowsHide: true, timeout: 5000 }).status === 0; } catch { rgAvailable = false; }
    }
  }
  return rgAvailable;
}

/**
 * Search with ripgrep when it's installed: much faster on big projects, and it skips what
 * .gitignore lists. Returns the hit lines, or null to fall back to the built-in search (no rg,
 * or a pattern rg's regex engine doesn't accept).
 */
function ripgrep({ pattern, full, glob, cwd, any, signal }) {
  if (!hasRipgrep()) return Promise.resolve(null);
  const args = ['--line-number', '--no-heading', '--color', 'never', '--null', '--hidden', '--max-columns', '400', '--max-filesize', '2M', '--max-count', '200'];
  for (const d of SKIP_DIRS) args.push('--glob', `!${d}/`);
  if (!any) args.push('--glob', '!.env', '--glob', '!.env.*');
  if (glob) args.push('--glob', glob.includes('/') ? glob : `**/${glob}`);
  args.push('-e', pattern, '--', full);
  return new Promise((resolve) => {
    const child = spawn('rg', args, { cwd, windowsHide: true });
    let out = '';
    let lines = 0;
    child.stdout.on('data', (d) => {
      out += d;
      lines += String(d).split('\n').length - 1;
      if (lines > 400) child.kill();
    });
    signal?.addEventListener('abort', () => child.kill(), { once: true });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      // 0 = matches, 1 = none; 2 = error (bad regex etc.) unless we stopped it ourselves.
      if (code === 2 && lines <= 400) return resolve(null);
      const hits = [];
      for (const l of out.split(/\r?\n/)) { // rg ends lines with \r\n on Windows
        const nul = l.indexOf('\u0000');
        if (nul < 0) continue;
        const m = /^(\d+):(.*)$/.exec(l.slice(nul + 1));
        if (!m) continue;
        hits.push(`${rel(cwd, path.resolve(cwd, l.slice(0, nul)))}:${m[1]}: ${truncate(m[2].trim(), 200)}`);
        if (hits.length >= 200) break;
      }
      resolve(hits);
    });
  });
}

// ── Permission prompt ───────────────────────────────────────────────────────
/**
 * Ask the user to approve an action. Returns { ok: true } or { ok: false, feedback }.
 * ctx.permissions: { mode, allow: Set, always: Set, canUseTool(name, args) } decides first:
 *   UltraCode allows everything; "don't ask again" answers and the allow list come next;
 *   the SDK's canUseTool callback is asked about anything that is not a plain read;
 *   then the mode (permissions.js) says allow or ask.
 * `preview` and `question` are data (see approval.js), never pre-coloured strings.
 * To ask, a front end that sets ctx.request gets a structured permission_request and answers
 * { choice: 'yes' | 'always' | 'no', feedback }. Otherwise the terminal draws the request
 * (ctx.select menu, or ctx.ask for one typed line). With neither (print mode, SDK) the action is
 * refused and the model is told how the user can allow it.
 */
async function permit(ctx, kind, title, preview, question) {
  const perms = ctx.permissions ?? {};
  // A Cavalry general or Infantry soldier asking: say which one.
  if (ctx.session?.agentId && !ctx.request) title = `${ctx.session.rank === 'cavalry' ? 'Cavalry' : 'Infantry'} "${ctx.session.description}": ${title}`;
  const mode = perms.mode ?? (perms.skip ? 'ultracode' : 'auto');
  if (mode === 'ultracode') return { ok: true };
  const always = (perms.always ??= new Set());
  const label = LABELS[ctx.tool];
  if (always.has(kind) || perms.allow?.has(ctx.tool) || (label && perms.allow?.has(label))) return { ok: true };
  const decision = decide(mode, ctx.tool, ctx.args, ctx.cwd);
  if (perms.canUseTool && (decision === 'ask' || !READ_TOOLS.has(ctx.tool))) {
    const r = await perms.canUseTool(ctx.tool, ctx.args);
    if (r === true || r?.behavior === 'allow') return { ok: true };
    return { ok: false, feedback: r?.message ?? '', external: true };
  }
  if (decision === 'allow') return { ok: true };
  if (ctx.request) {
    const a = await ctx.request(permissionRequest(ctx.tool, kind, title, preview, question));
    if (a?.choice === 'yes') return { ok: true };
    if (a?.choice === 'always') { always.add(kind); return { ok: true }; }
    return { ok: false, feedback: String(a?.feedback ?? '').trim() };
  }
  if (!ctx.ask) return { ok: false, nonInteractive: true, mode };
  const rows = previewRows(preview);
  const asked = questionText(question);
  ctx.pauseSpinner?.();
  line();
  if (ctx.select) {
    box([c.bold(c.warn('△ ' + title)), ...rows], c.warn); // MiMoCode's permission panel: a warning-coloured bar
    const pick = await ctx.select({
      question: asked,
      options: ['Yes', `Yes, and don't ask again for ${kind} this session`, 'No, and tell HieriesChat what to do differently'],
      escHint: 2,
    });
    if (pick === 0) { line(); return { ok: true }; }
    if (pick === 1) { always.add(kind); line(); return { ok: true }; }
    const feedback = pick === 2 ? (await ctx.ask(c.grey('  what should it do instead? (Enter to just stop) ❯ '))).trim() : '';
    line();
    return { ok: false, feedback };
  }
  box([c.bold(c.warn('△ ' + title)), ...rows, '', asked,
    `${c.accent('❯')} ${c.bold('1.')} Yes`,
    `  ${c.bold('2.')} Yes, and don't ask again for ${kind} this session`,
    `  ${c.bold('3.')} No, and tell the model what to do instead`], c.warn);
  for (;;) {
    const a = (await ctx.ask(c.accent('  choose 1/2/3 ❯ '))).trim().toLowerCase();
    if (a === '1' || a === 'y' || a === 'yes' || a === '') { line(); return { ok: true }; }
    if (a === '2' || a === 'a') { always.add(kind); line(); return { ok: true }; }
    if (a === '3' || a === 'n' || a === 'no') {
      const feedback = (await ctx.ask(c.grey('  what should it do instead? (Enter to just stop) ❯ '))).trim();
      line();
      return { ok: false, feedback };
    }
  }
}

let requestSeq = 0;
const requestId = (prefix) => `${prefix}_${Date.now().toString(36)}_${(++requestSeq).toString(36)}`;

/** The structured request a front end answers with { id, choice, feedback }. */
export function permissionRequest(tool, kind, title, preview, question) {
  return {
    type: 'permission_request', id: requestId('perm'), tool, kind, title, preview,
    question: question.text, subject: question.bold ?? null,
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'always', label: `Yes, and don't ask again for ${kind} this session` },
      { id: 'no', label: 'No, and say what to do instead', feedback: true },
    ],
  };
}

/** A question with an optional part to emphasise (the file name, the host). */
const ask = (text, bold) => ({ text, bold });
/** Lines for a preview: a web front end gets up to this many, the terminal shows fewer. */
const PREVIEW_LINES = 400;
/** Files bigger than this are read line by line by read_file instead of whole. */
export const LARGE_FILE_BYTES = 64 * 1024 * 1024;

/** read_file for a very large file: stream to the lines wanted, without loading the whole file. */
async function readLargeFile(full, start, limit, size) {
  const { createReadStream } = await import('node:fs');
  const readline = await import('node:readline');
  const lines = [];
  let n = 0;
  let more = false;
  const stream = createReadStream(full, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const l of rl) {
      n++;
      if (n < start) continue;
      if (lines.length >= limit) { more = true; break; }
      lines.push(l);
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  if (!lines.length && n < start) throw new ToolError(`offset ${start} is past the end of the file (${n} lines).`);
  // Number them from `start` (numberedLines counts from the first line it is given).
  const { body: raw, count } = numberedLines(lines, 1, limit);
  const body = raw.replace(/^ *(\d+)\t/gm, (_, k) => `${String(Number(k) + start - 1).padStart(5)}\t`);
  const next = start + count;
  const tail = more || count < lines.length ? `\n… (showing lines ${start}-${next - 1} of a ${(size / 1024 ** 2).toFixed(0)} MB file; read on with offset ${next})` : '';
  return { summary: `Read ${count} lines`, result: (body + tail) || '(empty file)' };
}

/** Text cut to PREVIEW_LINES lines, for the data a front end shows. */
const capLines = (t) => { const l = String(t).split('\n'); return l.length > PREVIEW_LINES ? l.slice(0, PREVIEW_LINES).join('\n') : String(t); };

// ── Implementations ─────────────────────────────────────────────────────────
// Each returns { summary, result } — summary is shown to the user, result goes to the model.
const impl = {
  // Run by the agent loop (agent.js runSubagent): it needs the model, which tools.js doesn't know.
  async task() { throw new ToolError('The task tool can only run inside the agent loop.'); },
  async send_cavalry() { throw new ToolError('send_cavalry can only run inside the agent loop.'); },
  async send_infantry() { throw new ToolError('send_infantry can only run inside the agent loop.'); },

  async read_file({ path: p, offset = 1, limit = 2000 }, ctx) {
    const full = resolveSafe(ctx.cwd, p, ctx.readRoots, ultra(ctx));
    guardSecret(full, ultra(ctx));
    const base = path.basename(full);
    const ok = await permit(ctx, 'file reads', 'Read file', { kind: 'path', path: rel(ctx.cwd, full) }, ask(`Allow reading ${base}?`, base));
    if (!ok.ok) return denied(ok, ctx);
    const start = Math.max(1, offset);
    // A very large file (an uploaded log or data dump) is streamed: only the lines asked for are kept.
    const st = await fs.stat(full);
    if (st.size > LARGE_FILE_BYTES) return readLargeFile(full, start, Math.min(Number(limit) || 2000, 2000), st.size);
    const text = await fs.readFile(full, 'utf8');
    const all = text.split(/\r?\n/);
    if (start > all.length && all.length > 1) throw new ToolError(`offset ${start} is past the end of the file (${all.length} lines).`);
    const { body, count } = numberedLines(all, start, Math.min(Number(limit) || 2000, 2000));
    const next = start + count;
    const more = next - 1 < all.length
      ? `\n… (showing lines ${start}-${next - 1} of ${all.length}; read on with offset ${next})`
      : '';
    return { summary: `Read ${count} lines`, result: (body + more) || '(empty file)' };
  },

  async list_dir({ path: p = '.', depth = 1 }, ctx) {
    const full = resolveSafe(ctx.cwd, p, ctx.readRoots, ultra(ctx));
    const ok = await permit(ctx, 'file reads', 'List folder', { kind: 'path', path: rel(ctx.cwd, full) }, ask('Allow listing this folder?'));
    if (!ok.ok) return denied(ok, ctx);
    const levels = Math.max(1, Math.min(6, Number(depth) || 1));
    if (levels > 1) {
      const { rows, more } = await tree(full, levels);
      return { summary: `Listed ${rows.length}${more ? '+' : ''} entries (${levels} levels)`, result: (rows.join('\n') || '(empty directory)') + (more ? `\n… more entries not shown; list a sub-folder to see them` : '') };
    }
    const entries = await fs.readdir(full, { withFileTypes: true });
    const rows = entries
      .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))
      .map((e) => (e.isDirectory() ? `${e.name}/${SKIP_DIRS.has(e.name) ? '  (skipped in searches)' : ''}` : e.name));
    return { summary: `Listed ${rows.length} entries`, result: rows.join('\n') || '(empty directory)' };
  },

  async search({ pattern, path: p = '.', glob }, ctx) {
    let re;
    try { re = new RegExp(pattern); } catch (e) { throw new ToolError(`Invalid regex: ${e.message}`); }
    const full = resolveSafe(ctx.cwd, p, ctx.readRoots, ultra(ctx));
    const ok = await permit(ctx, 'file reads', 'Search files', { kind: 'search', pattern: String(pattern), path: rel(ctx.cwd, full), glob: glob ?? null }, ask('Allow this search?'));
    if (!ok.ok) return denied(ok, ctx);
    const fast = await ripgrep({ pattern, full, glob, cwd: ctx.cwd, any: ultra(ctx), signal: ctx.signal });
    if (fast) return { summary: `Found ${fast.length}${fast.length >= 200 ? '+' : ''} matches`, result: fast.join('\n') || 'No matches.' };
    const nameRe = glob ? globToRegex(glob) : null;
    const stat = await fs.stat(full);
    const files = stat.isFile() ? [full] : walk(full);
    const hits = [];
    for await (const f of files) {
      if (nameRe && !nameRe.test(path.basename(f))) continue;
      const base = path.basename(f).toLowerCase();
      if (!ultra(ctx) && (base === '.env' || base.startsWith('.env.'))) continue;
      let text;
      try {
        const st = await fs.stat(f);
        if (st.size > 2_000_000) continue;
        text = await fs.readFile(f, 'utf8');
      } catch { continue; }
      if (text.includes('\u0000')) continue; // binary
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < 200; i++) {
        if (re.test(lines[i])) hits.push(`${rel(ctx.cwd, f)}:${i + 1}: ${truncate(lines[i].trim(), 200)}`);
      }
      if (hits.length >= 200) break;
    }
    return { summary: `Found ${hits.length}${hits.length >= 200 ? '+' : ''} matches`, result: hits.join('\n') || 'No matches.' };
  },

  async write_file({ path: p, content }, ctx) {
    const full = resolveSafe(ctx.cwd, p, [], ultra(ctx));
    guardSecret(full, ultra(ctx));
    const exists = await fs.stat(full).then(() => true, () => false);
    const lines = content.split('\n');
    const base = path.basename(full);
    const preview = { kind: 'write', path: rel(ctx.cwd, full), exists, startLine: 1, lines: lines.slice(0, PREVIEW_LINES), total: lines.length };
    const ok = await permit(ctx, 'file writes', `${exists ? 'Overwrite' : 'Create'} file`, preview, ask(`Do you want to ${exists ? 'overwrite' : 'create'} ${base}?`, base));
    if (!ok.ok) return denied(ok, ctx);
    recordBefore(ctx.session, full);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf8');
    recordAfter(ctx.session, full);
    return {
      summary: `Wrote ${lines.length} lines to ${rel(ctx.cwd, full)}`, result: `Wrote ${lines.length} lines to ${rel(ctx.cwd, full)}.`,
      display: { kind: 'write', path: rel(ctx.cwd, full), created: !exists, lines: lines.length, preview: lines.slice(0, PREVIEW_LINES) },
    };
  },

  async append_file({ path: p, content }, ctx) {
    const full = resolveSafe(ctx.cwd, p, [], ultra(ctx));
    guardSecret(full, ultra(ctx));
    const before = await fs.readFile(full, 'utf8').catch(() => { throw new ToolError(`${p} does not exist yet. Create it with write_file first.`); });
    const startLine = before.split('\n').length + (before.endsWith('\n') ? 0 : 1);
    const lines = content.split('\n');
    const base = path.basename(full);
    const preview = { kind: 'append', path: rel(ctx.cwd, full), startLine, lines: lines.slice(0, PREVIEW_LINES), total: lines.length };
    const ok = await permit(ctx, 'file writes', 'Append to file', preview, ask(`Add ${lines.length} lines to ${base}?`, base));
    if (!ok.ok) return denied(ok, ctx);
    const sep = before && !before.endsWith('\n') && !content.startsWith('\n') ? '\n' : '';
    recordBefore(ctx.session, full);
    await fs.appendFile(full, sep + content, 'utf8');
    recordAfter(ctx.session, full);
    return { display: { kind: 'append', path: rel(ctx.cwd, full), startLine, lines: lines.length, preview: lines.slice(0, PREVIEW_LINES) }, summary: `Added ${lines.length} lines to ${rel(ctx.cwd, full)}`, result: `Appended ${lines.length} lines to ${rel(ctx.cwd, full)} (now about ${startLine + lines.length - 1} lines).` };
  },

  async edit_file({ path: p, old_text, new_text, replace_all, edits }, ctx) {
    const full = resolveSafe(ctx.cwd, p, [], ultra(ctx));
    guardSecret(full, ultra(ctx));
    const list = Array.isArray(edits) && edits.length ? edits : [{ old_text, new_text, replace_all }];
    let text = await fs.readFile(full, 'utf8');
    const crlf = text.includes('\r\n');
    if (crlf) text = text.replace(/\r\n/g, '\n');
    // Apply every edit in memory first: if any fails, nothing is written.
    const applied = [];
    let updated = text;
    for (const [i, e] of list.entries()) {
      const which = list.length > 1 ? `Edit ${i + 1} of ${list.length}: ` : '';
      if (typeof e?.old_text !== 'string' || typeof e?.new_text !== 'string') throw new ToolError(`${which}old_text and new_text are required.`);
      const r = applyEdit(updated, e.old_text.replace(/\r\n/g, '\n'), e.new_text.replace(/\r\n/g, '\n'), !!e.replace_all);
      if (r.error) throw new ToolError(which + r.error + (list.length > 1 ? ' No edits were made.' : ''));
      applied.push(r);
      updated = r.text;
    }
    const base = path.basename(full);
    const preview = { kind: 'edit', path: rel(ctx.cwd, full), hunks: applied.map((r) => ({ startLine: r.startLine, old: r.oldShown, new: r.newShown })) };
    const ok = await permit(ctx, 'file edits', 'Edit file', preview, ask(`Do you want to make ${list.length > 1 ? 'these edits' : 'this edit'} to ${base}?`, base));
    if (!ok.ok) return denied(ok, ctx);
    recordBefore(ctx.session, full);
    await fs.writeFile(full, crlf ? updated.replace(/\n/g, '\r\n') : updated, 'utf8');
    recordAfter(ctx.session, full);
    const added = applied.reduce((a, r) => a + r.added, 0), removed = applied.reduce((a, r) => a + r.removed, 0);
    const notes = applied.map((r) => `at line ${r.startLine}${r.count > 1 ? ` (${r.count} places)` : ''}${r.fuzzy ? ' (matched ignoring indentation/trailing spaces)' : ''}`);
    return {
      display: { kind: 'edit', path: rel(ctx.cwd, full), added, removed, hunks: applied.map((r) => ({ startLine: r.startLine, old: capLines(r.oldShown), new: capLines(r.newShown) })) },
      summary: `Updated ${rel(ctx.cwd, full)}: ${c.green('+' + added)} ${c.red('-' + removed)} lines`,
      result: `Edited ${rel(ctx.cwd, full)} ${notes.join(', ')}.`,
    };
  },

  async move_file({ from, to }, ctx) {
    const src = resolveSafe(ctx.cwd, from, [], ultra(ctx));
    const dest = resolveSafe(ctx.cwd, to, [], ultra(ctx));
    guardSecret(src, ultra(ctx));
    guardSecret(dest, ultra(ctx));
    const st = await fs.stat(src).catch(() => { throw new ToolError(`${from} does not exist.`); });
    if (await fs.stat(dest).then(() => true, () => false)) throw new ToolError(`${to} already exists. Choose another path or merge the files with edit_file.`);
    if (inside(src, dest)) throw new ToolError('Cannot move a folder into itself.');
    const base = path.basename(src);
    const ok = await permit(ctx, 'file writes', `Move ${st.isDirectory() ? 'folder' : 'file'}`, { kind: 'move', from: rel(ctx.cwd, src), to: rel(ctx.cwd, dest) }, ask(`Move ${base}?`, base));
    if (!ok.ok) return denied(ok, ctx);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(src, dest);
    recordMove(ctx.session, src, dest);
    const refs = await findReferences(ctx.cwd, src, st.isDirectory(), dest);
    const inner = await relativeImports(ctx.cwd, dest, st.isDirectory());
    let note = refs.length
      ? `\nThese lines may still reference the old path; update them (imports, configs, docs):\n${refs.join('\n')}`
      : '\nNo references to the old path were found.';
    if (inner.length) note += `\nRelative imports inside the moved ${st.isDirectory() ? 'folder' : 'file'}; check they still resolve from the new location:\n${inner.join('\n')}`;
    return { display: { kind: 'move', from: rel(ctx.cwd, src), to: rel(ctx.cwd, dest), references: refs.length }, summary: `Moved ${rel(ctx.cwd, src)} → ${rel(ctx.cwd, dest)}${refs.length ? ` · ${refs.length} reference${refs.length === 1 ? '' : 's'} to update` : ''}`, result: `Moved ${rel(ctx.cwd, src)} to ${rel(ctx.cwd, dest)}.${note}` };
  },

  async run_command({ command }, ctx) {
    const note = (ctx.permissions?.mode ?? 'auto') === 'auto' ? 'Auto mode asks: this command is not on the safe list or could be destructive.' : null;
    const reason = note ? explainCommand(command, ctx.cwd) : null; // for a front end's card; the terminal shows note
    const ok = await permit(ctx, 'commands', 'Run command', { kind: 'command', command: String(command), note, reason }, ask('Do you want to run this command?'));
    if (!ok.ok) return denied(ok, ctx);
    ctx.resumeSpinner?.('Running');
    const { code, output } = await runShell(command, ctx.cwd, ctx.signal);
    ctx.pauseSpinner?.();
    const lines = output.trim().split('\n').filter(Boolean);
    const preview = lines.slice(0, 4).map((l) => truncate(l, cols() - 10)).join('\n') + (lines.length > 4 ? `\n… +${lines.length - 4} lines` : '');
    return {
      display: { kind: 'command', command: String(command), exitCode: code },
      summary: (preview || '(no output)') + (code ? `\nexit code ${code}` : ''),
      isError: code !== 0,
      result: cap(`exit code: ${code}\n${output || '(no output)'}`),
    };
  },

  async web_fetch({ url }, ctx) {
    let u;
    try { u = new URL(String(url)); } catch { throw new ToolError(`Invalid URL: ${url}`); }
    if (!/^https?:$/.test(u.protocol)) throw new ToolError('Only http(s) URLs can be fetched.');
    const ok = await permit(ctx, `fetches from ${u.hostname}`, 'Fetch web page', { kind: 'url', url: u.href }, ask(`Allow fetching from ${u.hostname}?`, u.hostname));
    if (!ok.ok) return denied(ok, ctx);
    ctx.resumeSpinner?.('Fetching');
    let r;
    try {
      r = await axios.get(u.href, {
        timeout: 20_000, maxContentLength: 5_000_000, maxRedirects: 5, responseType: 'arraybuffer', signal: ctx.signal,
        validateStatus: () => true,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HieriesChat-CLI)', Accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.5' },
      });
    } catch (e) {
      throw new ToolError(`Could not fetch ${u.href}: ${e.message}`);
    } finally { ctx.pauseSpinner?.(); }
    const type = String(r.headers['content-type'] || '');
    if (!/text|json|xml|javascript|html/.test(type) && type) {
      return { summary: `${r.status} · ${type} (not text)`, result: `Fetched ${u.href} (status ${r.status}) but its content type is ${type}, which isn't text.`, isError: true };
    }
    let text = Buffer.from(r.data).toString('utf8');
    if (/html/.test(type) || /^\s*<(!doctype|html)/i.test(text)) text = htmlToText(text);
    return {
      summary: `${r.status} · ${(text.length / 1000).toFixed(1)}k chars of text`,
      isError: r.status >= 400,
      result: cap(`URL: ${u.href}\nStatus: ${r.status}\n\n${text.trim() || '(empty page)'}`),
    };
  },

  async render_page({ target, widths, full_page: fullPage }, ctx) {
    const t = String(target ?? '').trim();
    if (!t) throw new ToolError('Give target: an HTML file in the project or an http(s) URL.');
    const isUrl = /^https?:\/\//i.test(t);
    if (!isUrl) {
      const full = resolveSafe(ctx.cwd, t.replace(/^file:\/\//i, ''), [], ultra(ctx));
      guardSecret(full, ultra(ctx));
      if (!(await fs.stat(full).then((st) => st.isFile() || st.isDirectory(), () => false))) throw new ToolError(`${t} does not exist.`);
    }
    const list = (Array.isArray(widths) && widths.length ? widths : DEFAULT_WIDTHS).map(Number).filter((w) => w >= 200 && w <= 3840).slice(0, 4);
    if (!list.length) throw new ToolError('widths must be between 200 and 3840 px.');
    const ok = await permit(ctx, 'page renders', 'Render page', isUrl ? { kind: 'url', url: t } : { kind: 'path', path: t }, ask(`Allow opening ${t} in a browser?`, t));
    if (!ok.ok) return denied(ok, ctx);
    ctx.resumeSpinner?.('Rendering');
    let r;
    try {
      r = await renderPage({ cwd: ctx.cwd, target: t, widths: list, fullPage, outDir: IMAGES_DIR, signal: ctx.signal });
    } catch (e) {
      throw new ToolError(`Could not render ${t}: ${String(e.message).split('\n')[0]}`);
    } finally { ctx.pauseSpinner?.(); }
    if (!r.available) return { summary: 'Playwright not installed: render skipped', result: NOT_AVAILABLE };
    const issues = r.shots.reduce((n, s) => n + (s.findings.overflow > 1 ? 1 : 0) + s.findings.unlabelled.length + s.findings.noAlt.length + s.findings.unnamed.length + s.findings.lowContrast.length, 0) + r.consoleErrors.length;
    return {
      summary: `Rendered at ${list.join(', ')}px · ${issues ? `${issues} finding${issues === 1 ? '' : 's'}` : 'no automatic findings'}`,
      result: reportText(r, t),
      display: { kind: 'screenshot', target: t, shots: r.shots.map((s) => ({ width: s.width, path: s.path })) },
      images: r.shots.map((s) => ({ path: s.path, mime: 'image/png' })),
    };
  },

  async web_search({ query, max_results = 8 }, ctx) {
    if (!String(query ?? '').trim()) throw new ToolError('query is empty.');
    const n = Math.max(1, Math.min(10, Number(max_results) || 8));
    const ok = await permit(ctx, 'web searches', 'Search the web', { kind: 'query', query: String(query) }, ask('Allow this web search?'));
    if (!ok.ok) return denied(ok, ctx);
    ctx.resumeSpinner?.('Searching the web');
    let results, engine;
    try { ({ results, engine } = await webSearch(String(query), n, ctx.signal)); }
    catch (e) { throw new ToolError(`Web search failed: ${e.message}`); }
    finally { ctx.pauseSpinner?.(); }
    const body = results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}${x.snippet ? '\n   ' + x.snippet : ''}`).join('\n\n');
    return { summary: `${results.length} results (${engine})`, result: body || 'No results.' };
  },

  async todo_write({ todos }, ctx) {
    if (!Array.isArray(todos)) throw new ToolError('todos must be an array of { content, status }.');
    const clean = todos.map((t) => ({
      content: String(t?.content ?? '').trim(),
      status: ['pending', 'in_progress', 'completed'].includes(t?.status) ? t.status : 'pending',
    })).filter((t) => t.content);
    if (ctx.session) ctx.session.todos = clean;
    const done = clean.filter((t) => t.status === 'completed').length;
    return {
      display: { kind: 'todos', todos: clean },
      summary: renderTodos(clean).join('\n') || '(empty list)',
      result: `Todo list updated: ${done}/${clean.length} completed.` + (clean.some((t) => t.status === 'in_progress') || done === clean.length ? '' : ' Mark the item you are working on as in_progress.'),
    };
  },

  async use_skill({ name }, ctx) {
    const skills = ctx.session?.skills;
    const key = String(name ?? '').toLowerCase().trim();
    const skill = skills?.get(key);
    if (!skill) throw new ToolError(`No skill named "${name}". Available: ${[...(skills?.keys() ?? [])].join(', ') || 'none'}.`);
    return { summary: `Loaded skill ${skill.name} (${skill.scope})`, result: renderSkill(skill) };
  },

  async ask_user({ questions: raw }, ctx) {
    const questions = cleanQuestions(raw);
    if (!ctx.request && !ctx.askQuestions) return { summary: 'Cannot ask (non-interactive)', result: ASK_NONINTERACTIVE, isError: true };
    const a = ctx.request ? await ctx.request(questionRequest(questions)) : await ctx.askQuestions(questions);
    if (!a || a.cancelled || !Array.isArray(a.answers)) {
      return { summary: 'Questions dismissed', result: 'The user dismissed the questions without answering. Continue with your best judgment (state the assumption you make), or stop and say what you need.' };
    }
    const text = answerText(questions, a.answers);
    return { summary: `Asked ${questions.length} question${questions.length === 1 ? '' : 's'}`, result: text };
  },

  async exit_plan_mode({ plan }, ctx) {
    const text = String(plan ?? '').trim();
    if (!text) throw new ToolError('Give the plan as Markdown in the "plan" argument.');
    if (ctx.permissions?.mode !== 'plan') throw new ToolError('Plan mode is not on, so there is nothing to approve. Carry on with the task.');
    const file = await savePlan(text);
    if (ctx.session) ctx.session.plan = { text, file };
    const where = file ? ` · saved to ${file}` : '';

    if (ctx.request) {
      const a = await ctx.request(planRequest(text, file));
      if (a?.choice === 'auto' || a?.choice === 'manual') return approved(a.choice, where);
      return keepPlanning(String(a?.feedback ?? '').trim());
    }

    if (!ctx.select && !ctx.ask) {
      // SDK / print mode: let canUseTool approve it, otherwise hand the plan back and stop.
      const r = ctx.permissions?.canUseTool ? await ctx.permissions.canUseTool('exit_plan_mode', { plan: text }) : null;
      if (r === true || r?.behavior === 'allow') return approved('auto', where);
      return {
        summary: `Plan ready${where}`, finalText: text, stopTurn: true,
        result: 'The plan was saved and handed to the user. HieriesChat is running non-interactively, so stop here and do not implement it.',
      };
    }

    ctx.pauseSpinner?.();
    const width = Math.min(cols() - 2, 100);
    line();
    box([c.bold(c.plan('Ready to code?')) + c.grey(where ? `  ${truncate(where.slice(3), width - 22)}` : ''), '', ...planRows(text, width - 4)], c.plan, width);
    const options = ['Yes, and auto-accept edits', 'Yes, and manually approve edits', 'No, keep planning'];
    let pick;
    if (ctx.select) pick = await ctx.select({ question: c.bold('Would you like to proceed?'), options, escHint: 2 });
    else {
      line(c.bold('  Would you like to proceed?'));
      options.forEach((o, i) => line(`  ${c.bold(`${i + 1}.`)} ${o}`));
      for (;;) {
        const a = (await ctx.ask(c.accent('  choose 1/2/3 ❯ '))).trim().toLowerCase();
        if (a === '1' || a === '' || a === 'y' || a === 'yes') { pick = 0; break; }
        if (a === '2') { pick = 1; break; }
        if (a === '3' || a === 'n' || a === 'no') { pick = 2; break; }
      }
    }
    if (pick === 0 || pick === 1) { line(); return approved(pick === 0 ? 'auto' : 'manual', where); }
    const feedback = pick === 2 ? (await ctx.ask(c.grey('  what should change in the plan? (Enter to just stop) ❯ '))).trim() : '';
    line();
    return keepPlanning(feedback);
  },
};

const ASK_NONINTERACTIVE = 'You cannot ask the user questions here (HieriesChat is running non-interactively). Do not try again: pick the most reasonable option, state your assumption in your reply, and continue.';

/** Validate and clamp the model's questions; throws a ToolError the model can fix. */
function cleanQuestions(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new ToolError('Give 1-4 questions in the "questions" argument.');
  return raw.slice(0, 4).map((q, i) => {
    const question = String(q?.question ?? '').trim();
    if (!question) throw new ToolError(`Question ${i + 1} has no text.`);
    const seen = new Set();
    const options = (Array.isArray(q?.options) ? q.options : []).map((o) => {
      const label = String(typeof o === 'string' ? o : o?.label ?? '').trim();
      const description = typeof o === 'object' && o?.description ? String(o.description).trim() : '';
      return description ? { label, description } : { label };
    }).filter((o) => o.label && !seen.has(o.label.toLowerCase()) && seen.add(o.label.toLowerCase())).slice(0, 4);
    if (options.length < 2) throw new ToolError(`Question ${i + 1} needs 2-4 distinct options (the user can always type their own answer).`);
    const header = String(q?.header ?? '').trim().slice(0, 12) || `Q${i + 1}`;
    return { question, header, multiSelect: q?.multiSelect === true, options };
  });
}

function answerText(questions, answers) {
  const lines = questions.map((q, i) => {
    const a = answers?.[i] ?? {};
    const picked = (Array.isArray(a.selected) ? a.selected : []).map(String).filter(Boolean);
    const other = typeof a.other === 'string' && a.other.trim() ? a.other.trim() : null;
    const parts = q.multiSelect ? [...picked, ...(other ? [other] : [])] : [other ?? picked[0]].filter(Boolean);
    return `"${q.question}" = "${parts.length ? parts.join(', ') : '(no answer)'}"`;
  });
  return `The user answered:\n${lines.join('\n')}`;
}

/** The structured questions a front end answers with { answers: [{ selected: string[], other: string|null }] } or { cancelled: true }. */
export function questionRequest(questions) {
  return { type: 'question_request', id: requestId('ask'), questions };
}

/** The structured plan approval a front end answers with { id, choice: 'auto' | 'manual' | 'keep', feedback }. */
export function planRequest(planMarkdown, file) {
  return {
    type: 'plan_request', id: requestId('plan'), planMarkdown, file: file ?? null,
    options: [
      { id: 'auto', label: 'Yes, and auto-accept edits' },
      { id: 'manual', label: 'Yes, and manually approve edits' },
      { id: 'keep', label: 'No, keep planning', feedback: true },
    ],
  };
}

function keepPlanning(feedback) {
  if (feedback) {
    return {
      summary: `Keep planning: ${truncate(feedback, 80)}`,
      result: `The user did not approve the plan yet and wants these changes: "${feedback}". Stay in plan mode, revise the plan, and call exit_plan_mode again.`,
    };
  }
  return {
    summary: 'Plan not approved · still in plan mode', stopTurn: true,
    result: 'The user did not approve the plan. Stay in plan mode and wait for their next message.',
  };
}

function approved(mode, where = '') {
  const how = mode === 'auto' ? 'Auto, so edits and safe commands run without asking' : 'Manual, so the user approves each action';
  return {
    summary: `Plan approved · ${mode === 'auto' ? 'auto-accepting edits' : 'approving edits manually'}${where}`,
    result: `The user approved your plan. The permission mode is now ${how}. Implement the plan now: track its steps with todo_write and work through them in order.`,
    switchMode: mode,
  };
}

/** Save a plan as Markdown under ~/.hierieschat/plans. Returns the file path, or null. */
async function savePlan(text) {
  const title = (/^#+\s+(.+)$/m.exec(text)?.[1] ?? text.split('\n')[0]).toLowerCase();
  const slug = title.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'plan';
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const file = path.join(HOME, 'plans', `${stamp}-${slug}.md`);
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text + '\n');
    return file;
  } catch { return null; }
}

/** Checklist lines for a todo list, coloured. */
export function renderTodos(todos) {
  return todos.map((t) => t.status === 'completed' ? c.grey('☒ \x1b[9m' + t.content + '\x1b[29m')
    : t.status === 'in_progress' ? c.accent('◼ ') + c.bold(t.content)
    : '☐ ' + t.content);
}

// ── Web helpers ─────────────────────────────────────────────────────────────
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENTITIES[e.toLowerCase()] ?? m;
});

export function htmlToText(html) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let s = html
    .replace(/<(script|style|noscript|svg|head|template|iframe)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(nav|footer)[\s\S]*?<\/\1>/gi, '')
    .replace(/<h([1-6])[^>]*>/gi, (_m, n) => '\n\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(pre)[^>]*>/gi, '\n```\n').replace(/<\/pre>/gi, '\n```\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|h[1-6]|ul|ol|table|blockquote)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  s = decode(s).replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  return (title ? `Title: ${decode(title).trim()}\n\n` : '') + s.trim();
}

/** Brave (BRAVE_API_KEY), Tavily (TAVILY_API_KEY), or DuckDuckGo's HTML page (no key). */
async function webSearch(query, n, signal) {
  if (process.env.BRAVE_API_KEY) {
    const r = await axios.get('https://api.search.brave.com/res/v1/web/search', {
      params: { q: query, count: n }, signal, timeout: 15_000,
      headers: { 'X-Subscription-Token': process.env.BRAVE_API_KEY, Accept: 'application/json' },
    });
    return { engine: 'Brave', results: (r.data?.web?.results ?? []).slice(0, n).map((x) => ({ title: x.title, url: x.url, snippet: htmlToText(x.description ?? '') })) };
  }
  if (process.env.TAVILY_API_KEY) {
    const r = await axios.post('https://api.tavily.com/search', { query, max_results: n }, {
      signal, timeout: 20_000, headers: { Authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
    });
    return { engine: 'Tavily', results: (r.data?.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: truncate(x.content ?? '', 300) })) };
  }
  const r = await axios.get('https://html.duckduckgo.com/html/', {
    params: { q: query }, signal, timeout: 15_000, responseType: 'text',
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' },
  });
  const html = String(r.data);
  const anchors = [...html.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  const results = [];
  anchors.forEach((m, i) => {
    if (results.length >= n) return;
    const segment = html.slice(m.index, anchors[i + 1]?.index ?? m.index + 4000);
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(segment)?.[1] ?? '';
    let url = decode(m[1]);
    const uddg = /[?&]uddg=([^&]+)/.exec(url)?.[1];
    if (uddg) url = decodeURIComponent(uddg);
    if (url.startsWith('//')) url = 'https:' + url;
    if (/duckduckgo\.com\/y\.js/.test(url)) return; // ads
    results.push({ title: decode(m[2].replace(/<[^>]+>/g, '')).trim(), url, snippet: decode(snippet.replace(/<[^>]+>/g, '')).trim() });
  });
  if (!results.length && /anomaly|captcha/i.test(html)) throw new Error('DuckDuckGo refused the automated request. Set BRAVE_API_KEY or TAVILY_API_KEY for reliable search.');
  return { engine: 'DuckDuckGo', results };
}

function denied({ feedback, nonInteractive, external, mode }, ctx) {
  if (nonInteractive) {
    const tool = ctx?.tool ?? 'this tool';
    const why = mode === 'manual' ? 'the permission mode is Manual' : 'Auto mode treats this action as risky';
    const msg = `Permission to use ${tool} was not granted: ${why}, HieriesChat is running non-interactively and nobody can approve it. ` +
      `Do not retry it. Finish what you can without it and tell the user they can allow it with --allowedTools ${tool}, or with --mode ${mode === 'manual' ? 'auto' : 'ultracode'}.`;
    return { summary: `Not allowed (${mode} mode, non-interactive). Allow with --allowedTools ${tool}`, result: msg, denied: true, isError: true };
  }
  const msg = feedback
    ? `The user denied this action and said: "${feedback}". Follow their instruction.`
    : external ? 'Permission for this action was denied. Do not retry it.' : 'The user denied this action. Stop and wait for their next instruction.';
  return { summary: 'Denied by user', result: msg, denied: true, stopTurn: !feedback && !external, isError: true };
}

/** Run a command the user configured (verifyCommand), without asking. Output is capped. */
export async function runCheckCommand(command, cwd, signal) {
  const r = await runShell(command, cwd, signal);
  return { code: r.code, output: cap(r.output.trim()) };
}

// On macOS and Linux each command gets a process group of its own, so a stop reaches what it started too.
// Closing the terminal then no longer reaches them by itself, so they are stopped when we exit.
const groups = new Set();
function killGroup(pid, sig) { try { process.kill(-pid, sig); } catch { /* already gone */ } }
let watchingExit = false;
function trackGroup(pid) {
  groups.add(pid);
  if (watchingExit) return;
  watchingExit = true;
  process.on('exit', () => { for (const g of groups) killGroup(g, 'SIGKILL'); });
  for (const [sig, code] of [['SIGHUP', 129], ['SIGTERM', 143]]) {
    process.on(sig, () => { if (process.listenerCount(sig) === 1) process.exit(code); }); // otherwise the other listener decides
  }
}

function runShell(command, cwd, signal) {
  return new Promise((resolve) => {
    const [cmd, args] = isWin
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`]]
      : ['bash', ['-lc', command]];
    const child = spawn(cmd, args, { cwd, windowsHide: true, env: commandEnv(), detached: !isWin });
    if (!isWin && child.pid) trackGroup(child.pid);
    let output = '';
    const add = (d) => { if (output.length < MAX_OUTPUT * 2) output += d.toString(); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    let settled = false;
    let grace = null;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      groups.delete(child.pid);
      signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    // Stop the command and everything it started. A process that escaped the tree (a server started
    // in the background, say) can keep the output pipe open so "close" never comes: don't wait on it.
    const kill = () => {
      try { isWin ? spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {}) : killGroup(child.pid, 'SIGTERM'); } catch { /* ignore */ }
      grace = setTimeout(() => {
        if (!isWin) killGroup(child.pid, 'SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ code: 1, output });
      }, 1500);
    };
    const timer = setTimeout(() => { output += '\n[timed out after 120s]'; kill(); }, 120_000);
    const onAbort = () => { output += '\n[interrupted by user]'; kill(); };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => finish({ code: 1, output: `Failed to start: ${e.message}` }));
    child.on('close', (code) => finish({ code: code ?? 1, output }));
  });
}

// ── Display label for a call, e.g. Read(src/api.js) ─────────────────────────
export const LABELS = {
  read_file: 'Read', list_dir: 'List', search: 'Search', write_file: 'Write', append_file: 'Append', edit_file: 'Update',
  move_file: 'Move', run_command: 'Bash', web_fetch: 'Fetch', web_search: 'WebSearch', todo_write: 'Todos', use_skill: 'Skill',
  ask_user: 'Ask', exit_plan_mode: 'Plan', task: 'Task', send_cavalry: 'Cavalry', send_infantry: 'Infantry', render_page: 'Render',
};
export function describeCall(name, args) {
  const label = LABELS[name] || name;
  const arg = name === 'run_command' ? truncate(String(args.command ?? '').split('\n')[0], 60)
    : name === 'search' ? `"${truncate(args.pattern ?? '', 40)}"${args.path ? ' in ' + args.path : ''}`
    : name === 'web_fetch' ? truncate(String(args.url ?? ''), 70)
    : name === 'render_page' ? truncate(String(args.target ?? ''), 70)
    : name === 'web_search' ? `"${truncate(String(args.query ?? ''), 60)}"`
    : name === 'todo_write' ? `${Array.isArray(args.todos) ? args.todos.length : 0} items`
    : name === 'use_skill' ? String(args.name ?? '')
    : name === 'exit_plan_mode' ? truncate((/^#+\s+(.+)$/m.exec(String(args.plan ?? ''))?.[1] ?? '').trim(), 60)
    : name === 'move_file' ? `${args.from ?? ''} → ${args.to ?? ''}`
    : name === 'task' || name === 'send_cavalry' || name === 'send_infantry' ? truncate(String(args.description ?? ''), 60)
    : args.path ?? (name === 'list_dir' ? '.' : '');
  return { label, arg };
}

/** Run one tool call. Never throws: errors become the tool result. */
export async function runTool(name, args, ctx) {
  const f = impl[name];
  if (!f) return { summary: `Unknown tool ${name}`, result: `Error: unknown tool "${name}".`, isError: true };
  const deny = ctx.permissions?.deny;
  if (deny?.has(name) || (LABELS[name] && deny?.has(LABELS[name]))) {
    const msg = `The ${name} tool is disabled by the user's settings. Do not use it.`;
    return { summary: 'Disabled by settings', result: msg, isError: true };
  }
  if (MODE_ONLY[name] && (ctx.permissions?.mode ?? 'auto') !== MODE_ONLY[name]) {
    const msg = `${name} only works in ${MODE_ONLY[name]} mode, and the current mode is ${ctx.permissions?.mode ?? 'auto'}. Don't call it; carry on with the work.`;
    return { summary: `Not in ${MODE_ONLY[name]} mode`, result: msg, isError: true };
  }
  if (ctx.permissions?.mode === 'plan') {
    const why = planModeBlock(name, args);
    if (why) return { summary: 'Blocked: plan mode is read-only', result: why, isError: true };
  }
  // File claims: a soldier writing owns its files; nobody else may change them meanwhile.
  if (WRITE_TOOLS.has(name) && ctx.session) {
    const targets = (name === 'move_file' ? [args.from, args.to] : [args.path]).filter(Boolean).map((p) => path.resolve(ctx.cwd, String(p)));
    const why = claimBlock(ctx.session, ctx.cwd, targets);
    if (why) return { summary: 'Blocked: the file belongs to another soldier', result: why, isError: true };
  }
  try {
    return await f(args, { ...ctx, tool: name, args });
  } catch (e) {
    const msg = e instanceof ToolError ? e.message : e.code === 'ENOENT' ? `File or folder not found: ${args.path ?? ''}` : `Error: ${e.message}`;
    return { summary: msg, result: msg, isError: true };
  }
}

/**
 * Tool schemas minus the ones the settings disable. The list does not depend on the permission
 * mode, so switching modes doesn't invalidate the provider's prompt cache.
 */
export function enabledToolSchemas(permissions) {
  const deny = permissions?.deny;
  return toolSchemas.filter((t) => {
    const name = t.function.name;
    return !deny?.size || (!deny.has(name) && !deny.has(LABELS[name]));
  });
}

/** Forget "don't ask again" answers (e.g. after /clear). */
export function resetPermissions(session) { session?.permissions?.always?.clear(); }
