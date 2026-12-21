#!/usr/bin/env node
// Eval runner: measures how well a model does real coding tasks with h-chat.
//
//   node test/evals/run.js -m nvidia:qwen/qwen4-35b-a3b
//   node test/evals/run.js -m nvidia:qwen/qwen4-35b-a3b,nvidia:z-ai/glm-5.3-flash --runs 3
//   node test/evals/run.js -m groq:llama-3.3-70b-versatile --tasks fix-failing-test,rename-symbol
//   node test/evals/run.js --runs 3 --compare test/evals/results/<baseline>.json
//   node test/evals/run.js --validate      (no model: every check must fail on its fixture
//                                           and pass on the task's solution/ folder)
//
// Each task is a folder in test/evals/tasks/ with:
//   task.json   { "prompt": "...", "timeout": 300 }   (timeout in seconds, optional)
//   fixture/    the starting project, copied to a fresh temp folder for every run
//   setup.js    optional: run in the temp folder first (e.g. to generate a large file)
//   check.js    run as `node check.js <projectDir> <resultFile> <eventsFile>`; exit 0 means pass.
//               resultFile is h-chat's final JSON result; eventsFile holds the stream-json events
//               (one per line: assistant replies with their tool calls, tool results, notices).
//   solution/   optional: files laid over the fixture to make a correct solution (--validate).
//               .eval-result.json / .eval-events.jsonl in it stand in for the model's output.
//
// The project copy is a git repository with one commit, so a check can look at `git diff`.
//
// Runs use real API calls (they cost credits) and run one at a time. Results are written to
// test/evals/results/<timestamp>.json and summed up per model at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const cli = path.join(repo, 'cli.js');
const tasksDir = path.join(here, 'tasks');

function parseArgs(argv) {
  const o = { models: [], runs: 1, tasks: null, mode: 'auto', keep: false, timeout: null, compare: null, validate: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '-m' || a === '--model') o.models.push(...next().split(',').filter(Boolean));
    else if (a === '--runs') o.runs = Math.max(1, Number(next()) || 1);
    else if (a === '--tasks') o.tasks = next().split(',').filter(Boolean);
    else if (a === '--mode') o.mode = next();
    else if (a === '--timeout') o.timeout = Number(next());
    else if (a === '--keep') o.keep = true;
    else if (a === '--compare') o.compare = next();
    else if (a === '--validate') o.validate = true;
    else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 27).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }
    else { console.error(`Unknown argument: ${a}`); process.exit(2); }
  }
  if (!o.models.length) o.models.push(''); // h-chat's default model
  return o;
}

function loadTasks(only) {
  const names = fs.readdirSync(tasksDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const unknown = (only ?? []).filter((n) => !names.includes(n));
  if (unknown.length) { console.error(`Unknown task(s): ${unknown.join(', ')}. Available: ${names.join(', ')}`); process.exit(2); }
  return names.filter((n) => !only || only.includes(n)).map((name) => {
    const dir = path.join(tasksDir, name);
    return { name, dir, ...JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8')) };
  });
}

/** Run a command; resolves { code, stdout, stderr, timedOut }. */
function run(cmd, args, { cwd, timeoutMs = 0, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = timeoutMs ? setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
      else child.kill('SIGKILL');
    }, timeoutMs) : null;
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: String(e), timedOut }); });
  });
}

/** A fresh copy of the task's fixture (plus setup.js), committed to a new git repository. */
async function prepare(task, overlay = null) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `hchat-eval-${task.name}-`));
  fs.cpSync(path.join(task.dir, 'fixture'), work, { recursive: true });
  if (fs.existsSync(path.join(task.dir, 'setup.js'))) await run(process.execPath, [path.join(task.dir, 'setup.js')], { cwd: work });
  const git = (...a) => run('git', a, { cwd: work, env: { GIT_AUTHOR_NAME: 'eval', GIT_AUTHOR_EMAIL: 'eval@localhost', GIT_COMMITTER_NAME: 'eval', GIT_COMMITTER_EMAIL: 'eval@localhost' } });
  await git('init', '-q');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'fixture', '--no-gpg-sign');
  if (overlay) fs.cpSync(overlay, work, { recursive: true });
  return work;
}

const sameCall = (c) => `${c.name}:${c.args}`;

/**
 * Failure modes seen in one run's events:
 *   repeatedCalls   a tool call identical to an earlier one (same tool, same arguments)
 *   repeatedErrors  a failing call identical to an earlier failing one (the "stuck loop")
 *   editMisses      edit_file calls whose old_text was not found
 *   noVerify        files were changed and no command ran after the last change
 *   noChanges       the run failed without changing any file
 */
export function failureModes(events, { pass = true } = {}) {
  const calls = new Map(); // tool_use id -> { name, args }
  const seen = new Set(), failed = new Set();
  const m = { repeatedCalls: 0, repeatedErrors: 0, editMisses: 0, noVerify: false, noChanges: false };
  let lastWrite = -1, lastCommand = -1, writes = 0;
  events.forEach((e, i) => {
    if (e.type === 'assistant' && !e.agent) {
      for (const tc of e.message?.tool_calls ?? []) {
        const c = { name: tc.function?.name, args: tc.function?.arguments ?? '' };
        calls.set(tc.id, c);
        if (seen.has(sameCall(c))) m.repeatedCalls++;
        seen.add(sameCall(c));
      }
    }
    if (e.type === 'tool_result' && !e.agent) {
      const c = calls.get(e.tool_use_id) ?? { name: e.name, args: '' };
      if (e.is_error) {
        if (failed.has(sameCall(c))) m.repeatedErrors++;
        failed.add(sameCall(c));
        if (c.name === 'edit_file' && /not found/i.test(String(e.content))) m.editMisses++;
      } else if (['write_file', 'append_file', 'edit_file', 'move_file'].includes(c.name)) { lastWrite = i; writes++; }
      if (c.name === 'run_command' || c.name === 'render_page') lastCommand = i;
    }
  });
  m.noVerify = writes > 0 && lastCommand < lastWrite;
  m.noChanges = !pass && writes === 0;
  return m;
}

async function runOne(task, model, opts) {
  const work = await prepare(task);
  const timeoutMs = (opts.timeout ?? task.timeout ?? 300) * 1000;
  const args = [cli, '-p', task.prompt, '--output-format', 'stream-json', '--mode', opts.mode];
  if (model) args.push('-m', model);
  const t0 = Date.now();
  const r = await run(process.execPath, args, { cwd: work, timeoutMs, env: { HIERIES_NO_UPDATE_CHECK: '1', NO_COLOR: '1' } });
  const wall = Date.now() - t0;

  const events = [];
  for (const l of r.stdout.split('\n')) { try { events.push(JSON.parse(l)); } catch { /* not JSON */ } }
  const result = [...events].reverse().find((e) => e.type === 'result') ?? null;
  const resultFile = path.join(work, '..', `${path.basename(work)}.result.json`);
  const eventsFile = path.join(work, '..', `${path.basename(work)}.events.jsonl`);
  fs.writeFileSync(resultFile, JSON.stringify(result ?? {}, null, 2));
  fs.writeFileSync(eventsFile, events.map((e) => JSON.stringify(e)).join('\n') + '\n');

  const check = await run(process.execPath, [path.join(task.dir, 'check.js'), work, resultFile, eventsFile], { cwd: work, timeoutMs: 120_000 });
  const pass = !r.timedOut && check.code === 0;
  if (!opts.keep) for (const f of [work, resultFile, eventsFile]) fs.rmSync(f, { recursive: true, force: true });

  return {
    task: task.name, model: result?.model ?? (model || 'default'), pass,
    error: r.timedOut ? `timed out after ${timeoutMs / 1000}s` : result?.is_error ? result.result : (!result ? (r.stderr.trim().split('\n').pop() || 'no JSON output') : null),
    check: pass ? null : (check.stdout + check.stderr).trim().slice(0, 500),
    ms: result?.duration_ms ?? wall,
    requests: result?.num_requests ?? 0,
    inTokens: result?.usage?.input_tokens ?? 0,
    outTokens: result?.usage?.output_tokens ?? 0,
    cachedTokens: result?.usage?.cached_input_tokens ?? 0,
    ttftMs: result?.timing?.avg_ttft_ms ?? null,
    tokensPerSec: result?.timing?.avg_tokens_per_sec ?? null,
    retries: result?.retries ?? 0,
    fallback: result?.fallback_model ?? null,
    failures: failureModes(events, { pass }),
    ...(opts.keep ? { dir: work } : {}),
  };
}

/**
 * --validate: no model. Each check must fail on the untouched fixture and pass once the task's
 * solution/ folder is laid over it. Returns the number of tasks that broke that rule.
 */
async function validate(tasks) {
  let bad = 0;
  for (const task of tasks) {
    const sol = path.join(task.dir, 'solution');
    const outcome = async (overlay) => {
      const work = await prepare(task, overlay);
      const take = (name, fallback) => {
        const f = path.join(work, name);
        if (!fs.existsSync(f)) return fallback;
        const text = fs.readFileSync(f, 'utf8');
        fs.rmSync(f);
        return text;
      };
      const resultFile = `${work}.result.json`, eventsFile = `${work}.events.jsonl`;
      fs.writeFileSync(resultFile, take('.eval-result.json', '{}'));
      fs.writeFileSync(eventsFile, take('.eval-events.jsonl', ''));
      const r = await run(process.execPath, [path.join(task.dir, 'check.js'), work, resultFile, eventsFile], { cwd: work, timeoutMs: 120_000 });
      for (const f of [work, resultFile, eventsFile]) fs.rmSync(f, { recursive: true, force: true });
      return { ok: r.code === 0, out: (r.stdout + r.stderr).trim().split('\n').pop() ?? '' };
    };
    const before = await outcome(null);
    const after = fs.existsSync(sol) ? await outcome(sol) : null;
    const good = !before.ok && (!after || after.ok);
    if (!good) bad++;
    console.log(`  ${good ? 'ok  ' : 'BAD '} ${task.name.padEnd(24)} fixture: ${before.ok ? 'PASSES (should fail)' : 'fails'}` +
      `  solution: ${after ? (after.ok ? 'passes' : `FAILS (${after.out.slice(0, 100)})`) : 'none'}`);
  }
  return bad;
}

const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const fmt = (n, d = 0) => (n == null ? '-' : n.toLocaleString(undefined, { maximumFractionDigits: d }));

export function summary(rows) {
  const byModel = new Map();
  for (const r of rows) { if (!byModel.has(r.model)) byModel.set(r.model, []); byModel.get(r.model).push(r); }
  const out = [];
  for (const [model, rs] of byModel) {
    const passed = rs.filter((r) => r.pass);
    out.push({
      model,
      passRate: `${passed.length}/${rs.length}`,
      tokensPerPass: passed.length ? Math.round(rs.reduce((a, r) => a + r.inTokens + r.outTokens, 0) / passed.length) : null,
      avgRequests: avg(rs.map((r) => r.requests)),
      avgSeconds: avg(rs.map((r) => r.ms / 1000)),
      avgTtftMs: avg(rs.map((r) => r.ttftMs)),
      avgTokensPerSec: avg(rs.map((r) => r.tokensPerSec)),
      cachedShare: (() => { const i = rs.reduce((a, r) => a + r.inTokens, 0); return i ? rs.reduce((a, r) => a + r.cachedTokens, 0) / i : 0; })(),
      retries: rs.reduce((a, r) => a + r.retries, 0),
      failures: Object.fromEntries(['repeatedCalls', 'repeatedErrors', 'editMisses', 'noVerify', 'noChanges']
        .map((k) => [k, rs.reduce((a, r) => a + Number(r.failures?.[k] ?? 0), 0)])),
      tasks: Object.fromEntries([...new Set(rs.map((r) => r.task))].map((t) => [t, `${rs.filter((r) => r.task === t && r.pass).length}/${rs.filter((r) => r.task === t).length}`])),
    });
  }
  return out;
}

const ratio = (s) => { const [a, b] = String(s).split('/').map(Number); return b ? a / b : 0; };
const delta = (a, b, d = 0) => (a == null || b == null ? '' : `${b - a >= 0 ? '+' : ''}${fmt(b - a, d)}`);

/** Print how a new summary differs from an older results file, per model. */
export function compare(oldSums, newSums) {
  const lines = [];
  for (const s of newSums) {
    const o = oldSums.find((x) => x.model === s.model);
    if (!o) { lines.push(`${s.model}: not in the old results`); continue; }
    lines.push(`${s.model}`);
    lines.push(`  pass rate   ${o.passRate} -> ${s.passRate}  (${delta(ratio(o.passRate) * 100, ratio(s.passRate) * 100, 0)} pts)`);
    const tokPct = o.tokensPerPass && s.tokensPerPass ? ` (${delta(0, ((s.tokensPerPass - o.tokensPerPass) / o.tokensPerPass) * 100, 0)}%)` : '';
    lines.push(`  tok/pass    ${fmt(o.tokensPerPass)} -> ${fmt(s.tokensPerPass)}${tokPct}`);
    lines.push(`  requests    ${fmt(o.avgRequests, 1)} -> ${fmt(s.avgRequests, 1)}`);
    for (const k of Object.keys(s.failures ?? {})) lines.push(`  ${k.padEnd(15)} ${o.failures?.[k] ?? '-'} -> ${s.failures[k]}`);
    const changed = Object.keys(s.tasks ?? {}).filter((t) => o.tasks?.[t] !== s.tasks[t]);
    for (const t of changed) lines.push(`  task ${t.padEnd(22)} ${o.tasks?.[t] ?? 'new'} -> ${s.tasks[t]}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const tasks = loadTasks(opts.tasks);
  if (opts.validate) {
    console.log(`Validating ${tasks.length} task check(s) without a model\n`);
    const bad = await validate(tasks);
    process.exit(bad ? 1 : 0);
  }
  const rows = [];
  console.log(`Running ${tasks.length} task(s) × ${opts.models.length} model(s) × ${opts.runs} run(s)\n`);
  for (const model of opts.models) {
    for (const task of tasks) {
      for (let i = 0; i < opts.runs; i++) {
        process.stdout.write(`  ${(model || 'default').padEnd(42)} ${task.name.padEnd(24)} run ${i + 1}  `);
        const r = await runOne(task, model, opts);
        rows.push(r);
        const f = Object.entries(r.failures).filter(([, v]) => v).map(([k, v]) => (v === true ? k : `${k}=${v}`));
        console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${fmt(r.ms / 1000, 1)}s  ${r.requests} req  ${fmt(r.inTokens + r.outTokens)} tok${f.length ? `  [${f.join(' ')}]` : ''}${r.error ? `  (${String(r.error).slice(0, 80)})` : ''}`);
      }
    }
  }

  const sums = summary(rows);
  console.log('\nmodel'.padEnd(44) + 'pass    tok/pass   req    secs   ttft(ms)  tok/s  cached  retries');
  for (const s of sums) {
    console.log(`${s.model.padEnd(43)} ${s.passRate.padEnd(7)} ${fmt(s.tokensPerPass).padStart(9)} ${fmt(s.avgRequests, 1).padStart(5)} ${fmt(s.avgSeconds, 1).padStart(7)} ${fmt(s.avgTtftMs).padStart(9)} ${fmt(s.avgTokensPerSec, 1).padStart(6)} ${(Math.round(s.cachedShare * 100) + '%').padStart(7)} ${String(s.retries).padStart(8)}`);
    console.log(`  failure modes: ${Object.entries(s.failures).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }
  if (opts.compare) {
    const old = JSON.parse(fs.readFileSync(path.resolve(opts.compare), 'utf8'));
    console.log(`\nCompared with ${opts.compare} (h-chat ${old.version ?? '?'}):\n${compare(old.summary ?? [], sums)}`);
  }

  const resultsDir = path.join(here, 'results');
  fs.mkdirSync(resultsDir, { recursive: true });
  const file = path.join(resultsDir, `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`);
  const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  fs.writeFileSync(file, JSON.stringify({ version, date: new Date().toISOString(), runs: opts.runs, summary: sums, rows }, null, 2) + '\n');
  console.log(`\nSaved ${path.relative(repo, file)}`);
}
