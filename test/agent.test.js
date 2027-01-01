// Offline tests for Phases 2-4: edits, pruning, parallel tools, prompt, sub-agents, verify step.
// The model is a local mock of an OpenAI-compatible server. Run: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-agent-test-'));
process.env.HIERIES_CONFIG_DIR = path.join(tmp, 'home');
process.env.NO_COLOR = '1';
const project = path.join(tmp, 'project');
fs.mkdirSync(project);

const { applyEdit, runTool, runCheckCommand } = await import('../src/tools.js');
const { pruneToolResults } = await import('../src/compact.js');
const { runTurn, systemPrompt, modeNote, abandonTurn, JUDGMENT } = await import('../src/agent.js');
const { projectSnapshot, gitBranch } = await import('../src/snapshot.js');

// ── Mock model server ───────────────────────────────────────────────────────
// `brain(body, n)` decides each reply: return { content } or { calls: [[name, args], …] }.
let brain = () => ({ content: 'ok' });
let n = 0;
const bodies = [];
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/slow')) { setTimeout(() => res.end('slow page'), 300); return; }
  if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'helper', context_length: 50_000 }] })); return; }
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const p = JSON.parse(body);
    bodies.push(p);
    const r = brain(p, n++);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = r.calls
      ? { tool_calls: r.calls.map(([name, args], i) => ({ index: i, id: `c${n}_${i}`, function: { name, arguments: JSON.stringify(args) } })) }
      : { content: r.content };
    res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: r.calls ? 'tool_calls' : 'stop' }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const mk = (id) => ({ id, type: 'openai-compatible', name: id, baseUrl: `${base}/v1`, apiKey: 'k', available: true });
const session = (settings = {}, mode = 'auto') => {
  const main = mk('main'), aux = mk('aux');
  return {
    cwd: project, settings, provider: main, providers: { main, aux }, model: 'm', modelSpec: 'main:m', maxTokens: 1000,
    contextWindow: 100_000, thinking: false, todos: [], readRoots: [],
    permissions: { mode, allow: new Set(), deny: new Set(), always: new Set() },
    messages: [{ role: 'system', content: 'sys' }],
  };
};
const reset = (fn) => { brain = fn; n = 0; bodies.length = 0; };

// ── edit_file ───────────────────────────────────────────────────────────────
test('applyEdit: exact, replace_all, and indentation-tolerant matching', () => {
  assert.equal(applyEdit('a b a', 'a', 'x').error ? 'err' : 'ok', 'err');
  assert.equal(applyEdit('a b a', 'a', 'x', true).text, 'x b x');
  const src = 'function f() {\n    if (x) {\n        go();\n    }\n}';
  const r = applyEdit(src, 'if (x) {\n    go();\n}', 'if (x) {\n    go(1);\n}');
  assert.equal(r.fuzzy, true);
  assert.equal(r.text, 'function f() {\n    if (x) {\n        go(1);\n    }\n}');
  assert.equal(applyEdit('  a\n  a\n', 'a ', 'b').error.includes('2 places'), true);
  assert.match(applyEdit('abc', 'zzz', 'y').error, /not found/);
  // Deleting lines with a fuzzy match leaves no stray indentation behind.
  assert.equal(applyEdit('x\n    gone();\ny', 'gone();  ', '').text, 'x\ny');
});

test('edit_file applies several edits at once, or none if one fails', async () => {
  const ctx = { cwd: project, permissions: { mode: 'auto', allow: new Set(), deny: new Set() } };
  fs.writeFileSync(path.join(project, 'e.js'), 'const a = 1;\nconst b = 2;\n');
  const ok = await runTool('edit_file', { path: 'e.js', edits: [{ old_text: 'a = 1', new_text: 'a = 10' }, { old_text: 'b = 2', new_text: 'b = 20' }] }, ctx);
  assert.ok(!ok.isError, ok.result);
  assert.equal(fs.readFileSync(path.join(project, 'e.js'), 'utf8'), 'const a = 10;\nconst b = 20;\n');
  const bad = await runTool('edit_file', { path: 'e.js', edits: [{ old_text: 'a = 10', new_text: 'a = 0' }, { old_text: 'nope', new_text: 'x' }] }, ctx);
  assert.equal(bad.isError, true);
  assert.match(bad.result, /Edit 2 of 2.*No edits were made/);
  assert.equal(fs.readFileSync(path.join(project, 'e.js'), 'utf8'), 'const a = 10;\nconst b = 20;\n');
});

// ── Pruning ─────────────────────────────────────────────────────────────────
test('pruneToolResults clears old long results, keeps recent and short ones', () => {
  const msgs = [{ role: 'system', content: 's' }];
  for (let i = 0; i < 12; i++) {
    msgs.push({ role: 'assistant', content: '', tool_calls: [{ id: `t${i}`, function: { name: 'read_file', arguments: JSON.stringify({ path: `f${i}.js` }) } }] });
    msgs.push({ role: 'tool', tool_call_id: `t${i}`, content: i === 1 ? 'short' : 'x'.repeat(2000) });
  }
  const freed = pruneToolResults(msgs, 8);
  assert.ok(freed > 5000);
  const tools = msgs.filter((m) => m.role === 'tool');
  assert.match(tools[0].content, /^\[cleared\] Output of read_file f0\.js \(2,000 characters\)/);
  assert.equal(tools[1].content, 'short');
  assert.match(tools[3].content, /^\[cleared\]/);
  assert.equal(tools[4].content.length, 2000); // the last 8 are kept
  assert.equal(pruneToolResults(msgs, 8), 0); // nothing more to clear
});

test('runTurn clears old tool output once the context passes the prune threshold', async () => {
  fs.writeFileSync(path.join(project, 'big.txt'), 'line of text\n'.repeat(400));
  reset((_p, i) => (i < 12 ? { calls: [['read_file', { path: 'big.txt' }]] } : { content: 'done' }));
  const s = session({ pruneThreshold: 0.3 });
  s.contextWindow = 30_000;
  const events = [];
  await runTurn(s, 'read it a lot', { emit: (e) => events.push(e) });
  assert.ok(events.some((e) => e.type === 'notice' && /Cleared old tool output/.test(e.text)));
  assert.ok(s.messages.some((m) => m.role === 'tool' && String(m.content).startsWith('[cleared]')));
});

// ── Parallel tools ──────────────────────────────────────────────────────────
test('read-only calls in one reply run at the same time; results stay in order', async () => {
  reset((_p, i) => (i === 0 ? { calls: [1, 2, 3].map((k) => ['web_fetch', { url: `${base}/slow?${k}` }]) } : { content: 'fetched' }));
  const s = session();
  const t0 = Date.now();
  const events = [];
  await runTurn(s, 'fetch three', { emit: (e) => events.push(e) });
  const ms = Date.now() - t0;
  assert.ok(ms < 800, `took ${ms}ms, expected the three 300ms fetches to overlap`);
  const order = events.filter((e) => e.type === 'tool_use' || e.type === 'tool_result').map((e) => `${e.type}:${e.id}`);
  assert.deepEqual(order, ['tool_use:c1_0', 'tool_result:c1_0', 'tool_use:c1_1', 'tool_result:c1_1', 'tool_use:c1_2', 'tool_result:c1_2']);
});

test('calls after a write in the same reply are not started early', async () => {
  fs.writeFileSync(path.join(project, 'order.txt'), 'old');
  reset((_p, i) => (i === 0
    ? { calls: [['read_file', { path: 'order.txt' }], ['write_file', { path: 'order.txt', content: 'new' }], ['read_file', { path: 'order.txt' }]] }
    : { content: 'done' }));
  const s = session();
  await runTurn(s, 'go', {});
  const tools = s.messages.filter((m) => m.role === 'tool');
  assert.match(tools[0].content, /old/);
  assert.match(tools[2].content, /new/);
});

// ── Prompt and mode notes ───────────────────────────────────────────────────
test('system prompt has no mode in it; the mode goes on the user message when it changes', async () => {
  assert.equal(systemPrompt('/p', { maxTokens: 65536 }), systemPrompt('/p', { maxTokens: 65536 }));
  assert.doesNotMatch(systemPrompt('/p', { maxTokens: 65536 }), /append_file in later calls/);
  assert.match(systemPrompt('/p', { maxTokens: 8192 }), /append_file in later calls/);
  // Both styles carry the same judgment block; compact's own rules stay under half of full's.
  for (const style of ['full', 'compact']) {
    assert.ok(systemPrompt('/p', { style }).includes(JUDGMENT), `${style} has the judgment block`);
    assert.equal(systemPrompt('/p', { style }), systemPrompt('/p', { style }), `${style} is byte-stable`);
  }
  assert.ok(systemPrompt('/p', { style: 'compact' }).length - JUDGMENT.length < (systemPrompt('/p').length - JUDGMENT.length) / 2);
  assert.match(JUDGMENT, /smallest change/);
  assert.match(JUDGMENT, /debugging skill/);
  assert.match(JUDGMENT, /frontend-design skill/);
  assert.ok(JUDGMENT.split('\n').length <= 10, 'the judgment block stays short');
  reset(() => ({ content: 'hi' }));
  const s = session();
  await runTurn(s, 'one', {});
  await runTurn(s, 'two', {});
  const users = s.messages.filter((m) => m.role === 'user');
  assert.ok(users[0].content.endsWith(modeNote('auto')));
  assert.equal(users[1].content, 'two');
  s.permissions.mode = 'manual';
  await runTurn(s, 'three', {});
  assert.ok(s.messages.filter((m) => m.role === 'user')[2].content.endsWith(modeNote('manual')));
});

test('project snapshot names the branch, toolchain and layout', () => {
  const p = path.join(tmp, 'snap');
  fs.mkdirSync(path.join(p, '.git'), { recursive: true });
  fs.mkdirSync(path.join(p, 'src'));
  fs.writeFileSync(path.join(p, '.git', 'HEAD'), 'ref: refs/heads/feature/x\n');
  fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', build: 'tsc' } }));
  fs.writeFileSync(path.join(p, 'pnpm-lock.yaml'), '');
  fs.writeFileSync(path.join(p, 'src', 'index.js'), '');
  assert.equal(gitBranch(path.join(p, 'src')), 'feature/x');
  const snap = projectSnapshot(p);
  assert.match(snap, /Git branch: feature\/x/);
  assert.match(snap, /Package manager: pnpm/);
  assert.match(snap, /Scripts: pnpm test, pnpm build/);
  assert.match(snap, /src\/\n  index\.js/);
  assert.equal(projectSnapshot(p, { projectSnapshot: false }), '');
});

// ── Plan model and aux model ────────────────────────────────────────────────
test('planModel is used in plan mode; compaction and sub-agents use auxModel', async () => {
  reset(() => ({ content: 'planned' }));
  const s = session({ planModel: 'aux:planner' }, 'plan');
  await runTurn(s, 'plan it', {});
  assert.equal(bodies[0].model, 'planner');
  s.permissions.mode = 'auto';
  await runTurn(s, 'do it', {});
  assert.equal(bodies[1].model, 'm');
});

// ── Sub-agents ──────────────────────────────────────────────────────────────
test('task runs a read-only sub-agent on the aux model and returns its report', async () => {
  fs.writeFileSync(path.join(project, 'secret-sauce.js'), 'export const SAUCE = 42;\n');
  reset((p) => {
    const sub = p.messages[0].content.startsWith('You are an Infantry scout');
    if (sub) {
      const names = p.tools.map((t) => t.function.name);
      assert.ok(!names.includes('write_file') && !names.includes('run_command') && !names.includes('task'));
      assert.equal(p.model, 'helper');
      return p.messages.some((m) => m.role === 'tool') ? { content: 'SAUCE is 42, in secret-sauce.js:1' } : { calls: [['read_file', { path: 'secret-sauce.js' }]] };
    }
    return p.messages.some((m) => m.role === 'tool') ? { content: 'The answer is 42.' } : { calls: [['task', { description: 'find sauce', prompt: 'What is SAUCE?' }]] };
  });
  const s = session({ auxModel: 'aux:helper' });
  const stats = await runTurn(s, 'what is the sauce?', {});
  assert.equal(bodies.length, 4, 'the sub-agent ran once');
  assert.equal(stats.result, 'The answer is 42.');
  const toolMsg = s.messages.find((m) => m.role === 'tool');
  assert.equal(toolMsg.content, 'SAUCE is 42, in secret-sauce.js:1');
  assert.equal(stats.inTokens, 200); // 2 parent + 2 sub-agent replies, 50 each
  // The sub-agent's messages don't leak into the parent conversation.
  assert.ok(!s.messages.some((m) => /Infantry scout/.test(String(m.content))));
});

// ── verifyCommand ───────────────────────────────────────────────────────────
test('verifyCommand failures go back to the model until the check passes', async () => {
  fs.writeFileSync(path.join(project, 'check.js'), "process.exit(require('fs').readFileSync('v.txt','utf8').trim() === 'good' ? 0 : 1)\n");
  let attempt = 0;
  reset((p) => {
    const last = p.messages[p.messages.length - 1];
    if (last.role === 'user' && /<verify>/.test(last.content)) { attempt++; return { calls: [['write_file', { path: 'v.txt', content: 'good' }]] }; }
    if (last.role === 'tool') return { content: 'done' };
    return { calls: [['write_file', { path: 'v.txt', content: 'bad' }]] };
  });
  const s = session({ verifyCommand: 'node check.js', selfReview: false });
  const events = [];
  const stats = await runTurn(s, 'write v.txt', { emit: (e) => events.push(e) });
  assert.equal(attempt, 1);
  assert.equal(stats.result, 'done');
  const verdicts = events.filter((e) => e.type === 'tool_result' && /verifyCommand/.test(e.summary)).map((e) => e.summary);
  assert.deepEqual(verdicts, ['verifyCommand failed (exit code 1)', 'verifyCommand passed']);
});

test('verifyCommand is not run when nothing was written', async () => {
  reset(() => ({ content: 'just talking' }));
  const s = session({ verifyCommand: 'node -e "process.exit(1)"' });
  const events = [];
  await runTurn(s, 'hello', { emit: (e) => events.push(e) });
  assert.ok(!events.some((e) => e.type === 'tool_result'));
});

// ── Interrupting ────────────────────────────────────────────────────────────
test('a stopped command returns right away', async () => {
  const ac = new AbortController();
  const cmd = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30';
  const t0 = Date.now();
  const p = runCheckCommand(cmd, project, ac.signal);
  setTimeout(() => ac.abort(), 500);
  const r = await p;
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0}ms`);
  assert.match(r.output, /interrupted by user/);
});

test('a stop also ends what the command started', { skip: process.platform === 'win32' && 'taskkill /T does this on Windows' }, async () => {
  const ac = new AbortController();
  const p = runCheckCommand('sleep 30 & echo "pid=$!"; wait', project, ac.signal);
  setTimeout(() => ac.abort(), 1000);
  const pid = Number(/pid=(\d+)/.exec((await p).output)[1]);
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('abandonTurn closes off the conversation, and the abandoned turn leaves it alone', async () => {
  // The slow page stands in for a tool call that doesn't respond to a stop.
  reset((_p, i) => (i === 0 ? { calls: [['web_fetch', { url: `${base}/slow` }]] } : { content: 'late' }));
  const s = session();
  let started;
  const inTool = new Promise((r) => { started = r; });
  const turn = runTurn(s, 'go', { emit: (e) => { if (e.type === 'tool_use') started(); } });
  await inTool;
  abandonTurn(s);
  const closed = JSON.stringify(s.messages);
  assert.equal(s.messages.at(-1).role, 'tool');
  assert.match(s.messages.at(-1).content, /Interrupted/);
  await turn; // the tool finishes later; its result and any further replies are dropped
  assert.equal(JSON.stringify(s.messages), closed, 'the abandoned turn changed the conversation');
  assert.equal(n, 1, 'the abandoned turn asked the model again');
});

// ── Stuck detector ──────────────────────────────────────────────────────────
test('stuck detector: same failing call twice, edit/re-read loops, reset by a passing check', async () => {
  const { createStuckDetector, STUCK_NOTE } = await import('../src/stuck.js');
  const d = createStuckDetector();
  assert.equal(d.record('run_command', { command: 'node x.js' }, true), null);
  assert.equal(d.record('run_command', { command: ' node   x.js ' }, true), STUCK_NOTE, 'whitespace differences still count as the same call');
  assert.equal(d.record('run_command', { command: 'node y.js' }, true), null);
  d.record('run_command', { command: 'pnpm test' }, false); // a passing check clears the history
  assert.equal(d.record('run_command', { command: 'node y.js' }, true), null);
  let note = null;
  for (let i = 0; i < 3; i++) { d.record('edit_file', { path: 'a.js' }, false); note = d.record('read_file', { path: 'a.js' }, false); }
  assert.match(note, /edited and re-read a\.js three times/);
  d.reset();
  for (let i = 0; i < 2; i++) { d.record('edit_file', { path: 'a.js' }, false); assert.equal(d.record('read_file', { path: './a.js' }, false), null); }
});

test('the agent loop puts the stuck note on the second identical failing call', async () => {
  reset((_p, i) => (i < 2 ? { calls: [['run_command', { command: 'node missing-file.js' }]] } : { content: 'gave up' }));
  const s = session();
  const events = [];
  await runTurn(s, 'run it', { emit: (e) => events.push(e) });
  const tools = s.messages.filter((m) => m.role === 'tool');
  assert.doesNotMatch(tools[0].content, /tried this twice/);
  assert.match(tools[1].content, /tried this twice\. Stop\./);
  assert.ok(events.some((e) => e.type === 'notice' && /different approach/.test(e.text)));
});

test('a passing check between two identical failures means no stuck note', async () => {
  fs.writeFileSync(path.join(project, 'ok.test.js'), "import { test } from 'node:test'; test('ok', () => {});");
  const calls = [['run_command', { command: 'node nope-404.js' }], ['run_command', { command: 'node --test ok.test.js' }], ['run_command', { command: 'node nope-404.js' }]];
  reset((_p, i) => (i < 3 ? { calls: [calls[i]] } : { content: 'done' }));
  const s = session();
  await runTurn(s, 'go', {});
  const tools = s.messages.filter((m) => m.role === 'tool');
  assert.equal(tools.length, 3);
  assert.ok(tools.every((m) => !/tried this twice/.test(m.content)));
});

test('edit_file misses show the closest lines with line numbers', async () => {
  const ctx = { cwd: project, permissions: { mode: 'auto', allow: new Set(), deny: new Set() } };
  fs.writeFileSync(path.join(project, 'near.js'), 'const a = 1;\nfunction total(items) {\n  let sum = 0\n  return sum\n}\n');
  const r = await runTool('edit_file', { path: 'near.js', old_text: '  let sum = 0;', new_text: '  let sum = 1;' }, ctx);
  assert.equal(r.isError, true);
  assert.match(r.result, /closest text in the file is at line 3/);
  assert.match(r.result, /\s3\t  let sum = 0/);
});

// ── Default check and self-review ───────────────────────────────────────────
test('deriveVerifyCommand: only the checks that apply to the files changed', async () => {
  const { deriveVerifyCommand } = await import('../src/snapshot.js');
  const p = path.join(tmp, 'derive');
  fs.mkdirSync(path.join(p, 'node_modules', '.bin'), { recursive: true });
  fs.writeFileSync(path.join(p, 'pnpm-lock.yaml'), '');
  fs.writeFileSync(path.join(p, 'tsconfig.json'), '{}');
  fs.writeFileSync(path.join(p, 'node_modules', '.bin', 'tsc'), '');
  fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
  assert.equal(deriveVerifyCommand(p, ['src/a.tsx']), 'pnpm exec tsc --noEmit && pnpm test');
  assert.equal(deriveVerifyCommand(p, ['src/a.js']), 'pnpm test');
  assert.equal(deriveVerifyCommand(p, ['README.md', 'docs/x.png']), null, 'docs-only edits run nothing');
  fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc -b', test: 'echo "Error: no test specified" && exit 1' } }));
  assert.equal(deriveVerifyCommand(p, ['a.ts']), 'pnpm run typecheck', 'npm\'s placeholder test script is not a check');
  assert.equal(deriveVerifyCommand(path.join(tmp, 'nothing-here'), ['a.js']), null);
});

test('without verifyCommand a derived check runs; verifyCommand: false turns it off', async () => {
  const p = path.join(tmp, 'derived-run');
  fs.mkdirSync(p, { recursive: true });
  // (Not node --test: inside this test run it would report to the parent runner instead of failing.)
  fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ scripts: { test: 'node check-value.cjs' } }));
  fs.writeFileSync(path.join(p, 'check-value.cjs'), "process.exit(/good/.test(require('fs').readFileSync(__dirname + '/value.js', 'utf8')) ? 0 : 1);\n");
  const brainFor = () => (pp) => {
    const last = pp.messages.at(-1);
    if (last.role === 'user' && /<verify>/.test(last.content)) return { calls: [['write_file', { path: 'value.js', content: "export default 'good';" }]] };
    if (last.role === 'tool') return { content: 'done' };
    return { calls: [['write_file', { path: 'value.js', content: "export default 'bad';" }]] };
  };
  reset(brainFor());
  let s = { ...session({ selfReview: false }), cwd: p };
  let events = [];
  await runTurn(s, 'write value.js', { emit: (e) => events.push(e) });
  const verdicts = events.filter((e) => e.type === 'tool_result' && e.display?.kind === 'check').map((e) => `${e.summary}${e.display.auto ? ' (auto)' : ''}`);
  assert.deepEqual(verdicts, ['Check failed (exit code 1) (auto)', 'Check passed (auto)']);
  assert.match(s.messages.find((m) => /<verify>/.test(m.content ?? '')).content, /`npm test` \(run automatically because you changed code\)/);

  reset(brainFor());
  s = { ...session({ selfReview: false, verifyCommand: false }), cwd: p };
  events = [];
  await runTurn(s, 'write value.js', { emit: (e) => events.push(e) });
  assert.ok(!events.some((e) => e.display?.kind === 'check'));

  // Manual mode would ask before running a command, so the derived check doesn't run.
  reset(brainFor());
  s = { ...session({ selfReview: false }, 'manual'), cwd: p };
  s.permissions.allow.add('write_file');
  events = [];
  await runTurn(s, 'write value.js', { emit: (e) => events.push(e) });
  assert.ok(!events.some((e) => e.display?.kind === 'check'));
});

test('self-review runs once after a normal turn that changed files, not after quick edits', async () => {
  const replies = (pp) => {
    const last = pp.messages.at(-1);
    if (last.role === 'user' && /<self-review>/.test(last.content)) return { content: 'Reviewed: done, nothing left over.' };
    if (last.role === 'tool') return { content: 'done' };
    return { calls: [['write_file', { path: 'review.txt', content: 'x' }]] };
  };
  reset(replies);
  const s = session({ verifyCommand: false });
  const stats = await runTurn(s, 'implement the review feature in review.txt', {});
  const reviews = s.messages.filter((m) => m.role === 'user' && /<self-review>/.test(m.content));
  assert.equal(reviews.length, 1);
  assert.match(reviews[0].content, /Files changed this turn: review\.txt\./);
  assert.equal(stats.result, 'Reviewed: done, nothing left over.');

  reset(replies);
  const quick = session({ verifyCommand: false });
  await runTurn(quick, 'change the color to blue', {});
  assert.ok(!quick.messages.some((m) => /<self-review>/.test(m.content ?? '')), 'simple edits skip the review');

  reset(() => ({ content: 'just an answer' }));
  const talk = session({ verifyCommand: false });
  await runTurn(talk, 'explain how the review works', {});
  assert.ok(!talk.messages.some((m) => /<self-review>/.test(m.content ?? '')), 'no files changed, no review');
});

// ── render_page ─────────────────────────────────────────────────────────────
test('render_page without Playwright says so and suggests reasoning from the CSS', async () => {
  fs.writeFileSync(path.join(project, 'page.html'), '<!doctype html><title>x</title><p>hi</p>');
  process.env.HIERIES_NO_PLAYWRIGHT = '1';
  try {
    const ctx = { cwd: project, permissions: { mode: 'auto', allow: new Set(), deny: new Set() } };
    const r = await runTool('render_page', { target: 'page.html' }, ctx);
    assert.ok(!r.isError);
    assert.match(r.result, /Playwright is not installed/);
    assert.equal(r.images, undefined);
    const outside = await runTool('render_page', { target: '../elsewhere.html' }, ctx);
    assert.equal(outside.isError, true);
  } finally { delete process.env.HIERIES_NO_PLAYWRIGHT; }
});

const { loadPlaywright } = await import('../src/renderpage.js');
const havePlaywright = !!(await loadPlaywright(project));

test('render_page screenshots each width, reports findings, and the model gets the images', { skip: !havePlaywright && 'Playwright not installed' }, async () => {
  fs.writeFileSync(path.join(project, 'wide.html'), '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="wide.css">' +
    '<h1>Signup</h1><input id="e" type="email"><img src="missing.png"><div class="wide">too wide</div>');
  fs.writeFileSync(path.join(project, 'wide.css'), '.wide { width: 900px; }');
  reset((pp, i) => (i === 0 ? { calls: [['render_page', { target: 'wide.html', widths: [375, 1280] }]] } : { content: 'looked' }));
  const s = session({ selfReview: false });
  const events = [];
  await runTurn(s, 'check the page', { emit: (e) => events.push(e) });
  const result = events.find((e) => e.type === 'tool_result' && e.name === 'render_page');
  assert.equal(result.display.kind, 'screenshot');
  assert.deepEqual(result.display.shots.map((x) => x.width), [375, 1280]);
  for (const shot of result.display.shots) assert.ok(fs.statSync(shot.path).size > 1000, 'a real PNG');
  assert.match(result.content, /375px:[\s\S]*horizontal scroll: page is \d+px wider/);
  assert.match(result.content, /inputs without a label: input#e/);
  assert.match(result.content, /images without alt/);
  assert.match(result.content, /missing\.png \(HTTP 404\)/);
  // The tool message is text; the screenshots follow as a user message the model can see.
  const i = s.messages.findIndex((m) => m.role === 'tool' && /The screenshots follow/.test(m.content));
  assert.ok(i > 0);
  const pics = s.messages[i + 1];
  assert.equal(pics.role, 'user');
  assert.match(pics.content, /^<render>/);
  assert.equal(pics.images.length, 2);
  const sent = bodies[1].messages.find((m) => m.role === 'user' && Array.isArray(m.content));
  assert.ok(sent.content.some((part) => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png;base64,')));

  // A model that can't read images gets the findings only.
  reset((pp, k) => (k === 0 ? { calls: [['render_page', { target: 'wide.html', widths: [375] }]] } : { content: 'ok' }));
  const blind = session({ selfReview: false });
  blind.provider.modelOptions = { m: { vision: false } };
  await runTurn(blind, 'check the page', {});
  assert.ok(!blind.messages.some((m) => m.images));
  assert.match(blind.messages.find((m) => m.role === 'tool').content, /can't read images/);
});
