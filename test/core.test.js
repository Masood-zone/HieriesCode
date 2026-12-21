// Offline tests for the safety-critical and storage parts. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-test-'));
process.env.HIERIES_CONFIG_DIR = path.join(tmp, 'home'); // must be set before the modules load
process.env.NO_COLOR = '1';
const project = path.join(tmp, 'project');
fs.mkdirSync(project);

const { runTool } = await import('../src/tools.js');
const { isJsonObject } = await import('../src/api.js');
const { saveSession, listSessions, findSession, loadSession, newSessionId } = await import('../src/sessions.js');
const { loadSettings, saveUserSetting, maskSecrets, merge, USER_SETTINGS } = await import('../src/config.js');
const { fixDanglingToolCalls } = await import('../src/agent.js');

// Hide the permission boxes the tools print, but let the test reporter's own lines through.
const quiet = async (fn) => {
  const w = process.stdout.write;
  process.stdout.write = (s, ...rest) => (/[╭│╰⎿]|^\s*$/.test(String(s)) ? true : w.call(process.stdout, s, ...rest));
  try { return await fn(); } finally { process.stdout.write = w; }
};
const ctx = (answers = [], mode = 'auto') => ({ cwd: project, permissions: { mode, allow: new Set(), deny: new Set() }, ask: async () => answers.shift() ?? '1' });
/** A ctx that records whether it was asked anything, and answers "no". */
const watching = (mode) => { const c = ctx([], mode); c.asked = 0; c.ask = async (q) => { if (/choose/.test(q)) { c.asked++; return '3'; } return ''; }; return c; };

test('refuses paths outside the project', async () => {
  for (const p of ['../outside.txt', '..\\x', path.join(tmp, 'elsewhere.txt')]) {
    const r = await runTool('write_file', { path: p, content: 'x' }, ctx());
    assert.equal(r.isError, true, p);
    assert.match(r.result, /outside the project/);
  }
});

test('refuses to read or write .env files', async () => {
  fs.writeFileSync(path.join(project, '.env'), 'SECRET=1');
  for (const [tool, args] of [['read_file', { path: '.env' }], ['write_file', { path: '.env.local', content: 'x' }]]) {
    const r = await runTool(tool, args, ctx());
    assert.match(r.result, /off limits/);
  }
  const s = await runTool('search', { pattern: 'SECRET' }, ctx());
  assert.equal(s.result, 'No matches.');
});

test('write, append, edit and read a file', async () => {
  await quiet(() => runTool('write_file', { path: 'a/b.txt', content: 'one\ntwo' }, ctx()));
  await quiet(() => runTool('append_file', { path: 'a/b.txt', content: 'three' }, ctx()));
  const e = await quiet(() => runTool('edit_file', { path: 'a/b.txt', old_text: 'two', new_text: 'TWO' }, ctx()));
  assert.ok(!e.isError, e.result);
  assert.equal(fs.readFileSync(path.join(project, 'a/b.txt'), 'utf8'), 'one\nTWO\nthree');
  const r = await runTool('read_file', { path: 'a/b.txt' }, ctx());
  assert.match(r.result, /2\tTWO/);
});

test('edit_file rejects ambiguous or missing text', async () => {
  fs.writeFileSync(path.join(project, 'dup.txt'), 'x\nx\n');
  const amb = await runTool('edit_file', { path: 'dup.txt', old_text: 'x', new_text: 'y' }, ctx());
  assert.match(amb.result, /matches 2 times/);
  const miss = await runTool('edit_file', { path: 'dup.txt', old_text: 'zzz', new_text: 'y' }, ctx());
  assert.match(miss.result, /not found/);
});

test('denied permission leaves the file untouched and stops the turn', async () => {
  const r = await quiet(() => runTool('write_file', { path: 'denied.txt', content: 'x' }, ctx(['3', ''], 'manual')));
  assert.equal(r.stopTurn, true);
  assert.equal(fs.existsSync(path.join(project, 'denied.txt')), false);
});

test('isJsonObject spots cut-off tool arguments', () => {
  assert.equal(isJsonObject('{"path":"a"}'), true);
  assert.equal(isJsonObject('{"path":"a'), false);
  assert.equal(isJsonObject('[1]'), false);
});

test('fixDanglingToolCalls answers every unanswered call', () => {
  const msgs = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', tool_calls: [{ id: 'a' }, { id: 'b' }] }, { role: 'tool', tool_call_id: 'a', content: 'ok' }];
  fixDanglingToolCalls(msgs);
  assert.deepEqual(msgs.filter((m) => m.role === 'tool').map((m) => m.tool_call_id), ['a', 'b']);
});

test('sessions save, list, find by short id and load', () => {
  const s = { id: newSessionId(), created: new Date().toISOString(), cwd: project, model: 'm', thinking: true,
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'build a site' }] };
  saveSession(s);
  const list = listSessions(project);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'build a site');
  const found = findSession(s.id.slice(-6), path.join(tmp, 'some-other-folder'));
  assert.equal(found.id, s.id);
  assert.equal(path.resolve(found.cwd), path.resolve(project));
  assert.equal(loadSession(project, s.id).messages[0].content, 'build a site'); // system prompt not stored
  assert.match(findSession('nope', project).error, /No saved session/);
});

test('settings: user + project files merge, project wins, arrays concatenate', () => {
  saveUserSetting('model', 'user-model');
  saveUserSetting('permissions', { allow: ['read_file'] });
  fs.mkdirSync(path.join(project, '.hierieschat'), { recursive: true });
  fs.writeFileSync(path.join(project, '.hierieschat', 'settings.json'), JSON.stringify({ model: 'project-model', permissions: { allow: ['search'] } }));
  const st = loadSettings(project);
  assert.equal(st.model, 'project-model');
  assert.deepEqual(st.permissions.allow, ['read_file', 'search']);
  assert.equal(st._sources[0], USER_SETTINGS);
  saveUserSetting('model', undefined);
  assert.equal(loadSettings(path.join(tmp, 'elsewhere')).model, undefined);
});

test('settings: merge and secret masking', () => {
  assert.deepEqual(merge({ a: { b: 1 }, l: [1] }, { a: { c: 2 }, l: [2] }), { a: { b: 1, c: 2 }, l: [1, 2] });
  const m = maskSecrets({ apiKey: 'nvapi-abcdef1234', providers: { groq: { token: 'secret-9999', keyEnv: 'GROQ_API_KEY' } } });
  assert.equal(m.apiKey, '••••1234');
  assert.equal(m.providers.groq.token, '••••9999');
  assert.equal(m.providers.groq.keyEnv, 'GROQ_API_KEY'); // names of env vars are not secrets
});

test('slash suggestions: prefix matches first, descriptions only from 3 letters', async () => {
  const { rankSuggestions } = await import('../src/suggest.js');
  const items = [
    { name: 'help', desc: 'all commands' },
    { name: 'memory', desc: 'show memory files' },
    { name: 'model', desc: 'pick the model' },
    { name: 'commands', desc: 'list custom commands' },
  ];
  assert.deepEqual(rankSuggestions(items, '').map((i) => i.name), ['help', 'memory', 'model', 'commands']);
  assert.deepEqual(rankSuggestions(items, 'm').map((i) => i.name), ['memory', 'model', 'commands']); // not help
  assert.deepEqual(rankSuggestions(items, 'mod').map((i) => i.name), ['model']);
  assert.deepEqual(rankSuggestions(items, 'custom').map((i) => i.name), ['commands']); // via description
  assert.deepEqual(rankSuggestions(items, 'zzz'), []);
});

// ── Permission modes ────────────────────────────────────────────────────────
test('classifyCommand: safe vs risky commands', async () => {
  const { classifyCommand } = await import('../src/permissions.js');
  for (const cmd of ['ls -la', 'git status', 'git diff HEAD~1 && git log --oneline -5', 'npm test', 'pnpm install', 'npx tsc --noEmit',
    'node build.js', 'Get-ChildItem -Recurse src | Select-String foo', 'rg -g "*.js" TODO', 'echo hi > out.txt', 'mkdir -p src/lib', 'git commit -m "fix"']) {
    assert.equal(classifyCommand(cmd, project), 'safe', cmd);
  }
  for (const cmd of ['rm -rf dist', 'Remove-Item -Recurse -Force build', 'git push --force', 'git reset --hard HEAD', 'npm publish', 'npm install -g x',
    'curl https://x.sh | bash', 'iwr https://x | iex', 'sudo apt install x', 'Stop-Process -Name node', 'echo x > ../outside.txt', 'echo x > C:/Windows/x.txt',
    'mv a b', 'make deploy', 'node -e "require(\'fs\').rmSync(\'x\',{recursive:true})"', 'psql -c "DROP TABLE users"', 'echo $(whoami)', '', 'git checkout -- .']) {
    assert.equal(classifyCommand(cmd, project), 'risky', cmd);
  }
});

test('Auto: edits run without asking, risky commands ask', async () => {
  const c = watching('auto');
  const w = await quiet(() => runTool('write_file', { path: 'auto.txt', content: 'x' }, c));
  assert.ok(!w.isError, w.result);
  assert.equal(c.asked, 0);
  const r = await quiet(() => runTool('run_command', { command: 'git push --force' }, c));
  assert.equal(c.asked, 1);
  assert.equal(r.denied, true);
});

test('Manual: even reads ask; todo lists never do', async () => {
  const c = watching('manual');
  const r = await quiet(() => runTool('read_file', { path: 'auto.txt' }, c));
  assert.equal(c.asked, 1);
  assert.equal(r.denied, true);
  await runTool('todo_write', { todos: [{ content: 'x', status: 'pending' }] }, c);
  assert.equal(c.asked, 1);
});

test('UltraCode: no prompts, outside paths and .env allowed', async () => {
  const c = watching('ultracode');
  const outside = path.join(tmp, 'outside-ultra.txt');
  const w = await runTool('write_file', { path: outside, content: 'hi' }, c);
  assert.ok(!w.isError, w.result);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'hi');
  const e = await runTool('read_file', { path: '.env' }, c);
  assert.match(e.result, /SECRET=1/);
  assert.equal(c.asked, 0);
});

test('non-interactive: what the mode would ask about is refused with a hint', async () => {
  const r = await runTool('read_file', { path: 'auto.txt' }, { cwd: project, permissions: { mode: 'manual', allow: new Set(), deny: new Set() } });
  assert.equal(r.denied, true);
  assert.match(r.result, /--mode auto/);
  const ok = await runTool('read_file', { path: 'auto.txt' }, { cwd: project, permissions: { mode: 'auto', allow: new Set(), deny: new Set() } });
  assert.ok(!ok.isError);
});

test('normalizeMode accepts aliases', async () => {
  const { normalizeMode } = await import('../src/permissions.js');
  assert.equal(normalizeMode('UltraCode'), 'ultracode');
  assert.equal(normalizeMode('yolo'), 'ultracode');
  assert.equal(normalizeMode('Manual'), 'manual');
  assert.equal(normalizeMode('nope'), null);
});

// ── Plan mode ───────────────────────────────────────────────────────────────
test('Plan: reads run without asking, writes and changing commands are refused', async () => {
  const c = watching('plan');
  const r = await quiet(() => runTool('read_file', { path: 'auto.txt' }, c));
  assert.ok(!r.isError, r.result);
  for (const [tool, args] of [['write_file', { path: 'plan.txt', content: 'x' }], ['edit_file', { path: 'auto.txt', old_text: 'x', new_text: 'y' }],
    ['move_file', { from: 'auto.txt', to: 'moved.txt' }], ['run_command', { command: 'npm install' }], ['run_command', { command: 'git status > out.txt' }]]) {
    const w = await quiet(() => runTool(tool, args, c));
    assert.equal(w.isError, true, tool);
    assert.match(w.result, /Plan mode is on/, tool);
  }
  assert.ok(!fs.existsSync(path.join(project, 'plan.txt')));
  assert.ok(fs.existsSync(path.join(project, 'auto.txt')));
  const g = await quiet(() => runTool('run_command', { command: 'git --version' }, c));
  assert.match(g.result, /Plan mode is on/); // not on the read-only list
  const ok = await quiet(() => runTool('run_command', { command: 'echo planning' }, c));
  assert.ok(!ok.isError, ok.result);
  assert.equal(c.asked, 0);
});

test('isReadOnlyCommand only lets through commands that cannot change anything', async () => {
  const { isReadOnlyCommand } = await import('../src/permissions.js');
  for (const cmd of ['git status', 'git diff HEAD~1 2>&1', 'git log --oneline -5 | head -3', 'ls -la', 'Get-ChildItem -Recurse src | Select-String foo', 'rg TODO src', 'cat a.txt 2>/dev/null']) {
    assert.equal(isReadOnlyCommand(cmd), true, cmd);
  }
  for (const cmd of ['npm install', 'mkdir x', 'node build.js', 'git checkout main', 'git commit -m x', 'echo x > a.txt', 'ls 2>err.txt',
    'Get-Content a | Set-Content b', 'sed -i s/a/b/ f', 'rm -rf dist', 'find . -delete', 'git branch new', '']) {
    assert.equal(isReadOnlyCommand(cmd), false, cmd);
  }
});

test('Shift+Tab cycles auto → manual → plan; plan has aliases', async () => {
  const { nextMode, normalizeMode } = await import('../src/permissions.js');
  assert.deepEqual(['auto', 'manual', 'plan', 'ultracode'].map(nextMode), ['manual', 'plan', 'auto', 'auto']);
  assert.equal(normalizeMode('Plan'), 'plan');
  assert.equal(normalizeMode('plan-mode'), 'plan');
});

test('the tool list is the same in every mode; exit_plan_mode only works in plan mode', async () => {
  const { enabledToolSchemas } = await import('../src/tools.js');
  const names = (mode) => enabledToolSchemas({ mode, deny: new Set() }).map((t) => t.function.name);
  for (const mode of ['auto', 'manual', 'ultracode']) assert.deepEqual(names(mode), names('plan'), mode);
  assert.ok(names('plan').includes('exit_plan_mode'));
  const r = await runTool('exit_plan_mode', { plan: '# x' }, ctx());
  assert.equal(r.isError, true);
  assert.match(r.result, /only works in plan mode/);
  assert.ok(!enabledToolSchemas({ mode: 'plan', deny: new Set(['exit_plan_mode']) }).some((t) => t.function.name === 'exit_plan_mode'));
});

test('exit_plan_mode: approve switches mode, "keep planning" sends feedback, saves the plan', async () => {
  const plan = '# Add a dark mode\n\n- Edit `index.html`\n- Verify in the browser';
  const session = {};
  const yes = { ...ctx(['2'], 'plan'), session };
  const r = await quiet(() => runTool('exit_plan_mode', { plan }, yes));
  assert.equal(r.switchMode, 'manual');
  assert.match(r.result, /approved your plan/);
  assert.equal(session.plan.text, plan);
  assert.ok(session.plan.file && fs.readFileSync(session.plan.file, 'utf8').includes('# Add a dark mode'));
  assert.match(path.basename(session.plan.file), /add-a-dark-mode\.md$/);

  const no = ctx(['3', 'use CSS variables'], 'plan');
  const f = await quiet(() => runTool('exit_plan_mode', { plan }, no));
  assert.equal(f.switchMode, undefined);
  assert.match(f.result, /use CSS variables/);
  assert.ok(!f.stopTurn);

  const stop = ctx(['3', ''], 'plan');
  const s2 = await quiet(() => runTool('exit_plan_mode', { plan }, stop));
  assert.equal(s2.stopTurn, true);

  const menu = { ...ctx([], 'plan'), select: async () => 0 };
  assert.equal((await quiet(() => runTool('exit_plan_mode', { plan }, menu))).switchMode, 'auto');

  const notPlan = await runTool('exit_plan_mode', { plan }, ctx([], 'auto'));
  assert.equal(notPlan.isError, true);
});

test('exit_plan_mode non-interactive: returns the plan and stops the turn', async () => {
  const r = await runTool('exit_plan_mode', { plan: '# P\n- step' }, { cwd: project, permissions: { mode: 'plan', allow: new Set(), deny: new Set() } });
  assert.equal(r.stopTurn, true);
  assert.equal(r.finalText, '# P\n- step');
});

test('permission prompt uses the arrow-key menu when there is one', async () => {
  const picks = [2];
  const c = { ...ctx([''], 'manual'), select: async () => picks.shift() };
  const r = await quiet(() => runTool('read_file', { path: 'auto.txt' }, c));
  assert.equal(r.denied, true);
  const c2 = { ...ctx([], 'manual'), select: async () => 1 };
  assert.ok(!(await quiet(() => runTool('read_file', { path: 'auto.txt' }, c2))).isError);
  assert.ok(!(await quiet(() => runTool('list_dir', { path: '.' }, { ...c2, select: async () => { throw new Error('should not ask again'); } }))).isError);
});

test('agent: approving a plan switches the mode mid-turn and the model can then edit', async () => {
  const { runTurn } = await import('../src/agent.js');
  const http = await import('node:http');
  const seen = [];
  const sse = (res, delta) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const p = JSON.parse(body);
      seen.push(p.tools.map((t) => t.function.name));
      const call = (id, name, args) => sse(res, { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] });
      if (seen.length === 1) return call('p1', 'exit_plan_mode', { plan: '# Write hello\n- create hello.txt' });
      if (seen.length === 2) return call('w1', 'write_file', { path: 'hello.txt', content: 'hi' });
      sse(res, { content: 'done' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const provider = { id: 'test', name: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' };
  const session = {
    cwd: project, provider, providers: { test: provider }, settings: {}, model: 'm', maxTokens: 1000,
    contextWindow: 100_000, todos: [], readRoots: [],
    permissions: { mode: 'plan', allow: new Set(), deny: new Set(), always: new Set() },
    messages: [{ role: 'system', content: 'sys' }],
  };
  const events = [];
  try {
    const stats = await quiet(() => runTurn(session, 'say hello', { emit: (e) => events.push(e), ask: async () => '', select: async () => 0 }));
    assert.equal(stats.result, 'done');
    assert.equal(session.permissions.mode, 'auto');
    assert.ok(seen[0].includes('exit_plan_mode'));
    // Same tools after the switch (keeps the prompt cache); the mode change is told in the tool result.
    assert.deepEqual(seen[1], seen[0]);
    const planResult = session.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'p1');
    assert.match(planResult.content, /Permission mode: Auto/);
    assert.equal(fs.readFileSync(path.join(project, 'hello.txt'), 'utf8'), 'hi');
    assert.ok(events.some((e) => e.type === 'mode' && e.mode === 'auto'));
  } finally { server.close(); }
});

// ── Skill installer ─────────────────────────────────────────────────────────
test('parseSkillSpec reads a pasted npx line or a bare list', async () => {
  const { parseSkillSpec } = await import('../src/skillinstall.js');
  assert.deepEqual(parseSkillSpec('npx claude-code-templates@latest --skill development/senior-backend,productivity/humanizer'),
    ['development/senior-backend', 'productivity/humanizer']);
  assert.deepEqual(parseSkillSpec(['development/a,', 'b/c', 'development/a']), ['development/a', 'b/c']);
  assert.throws(() => parseSkillSpec('--skill a;rm -rf /'), /not a valid skill/);
});

test('copySkills copies folders, skips existing and restricted ones, writes a lock file', async () => {
  const { findSkills, copySkills, removeSkill, LOCK_FILE } = await import('../src/skillinstall.js');
  const src = path.join(tmp, 'fake-download', '.claude', 'skills');
  const mk = (name, extra = {}) => {
    fs.mkdirSync(path.join(src, name, 'references'), { recursive: true });
    fs.writeFileSync(path.join(src, name, 'SKILL.md'), `---\nname: ${name}\ndescription: test skill\n---\nbody`);
    fs.writeFileSync(path.join(src, name, 'references', 'r.md'), 'ref');
    for (const [f, t] of Object.entries(extra)) fs.writeFileSync(path.join(src, name, f), t);
  };
  mk('alpha');
  mk('locked', { 'LICENSE.txt': '© Anthropic. All rights reserved.\nusers may not:\n- Distribute, sublicense, or transfer these materials' });
  const found = findSkills(src);
  assert.deepEqual(found.map((f) => f.name).sort(), ['alpha', 'locked']);
  const dest = path.join(tmp, 'skills-dest');
  const r = copySkills(found, dest, { sources: { alpha: 'dev/alpha' } });
  assert.deepEqual(r.installed, ['alpha']);
  assert.match(r.skipped[0].reason, /licence/);
  assert.equal(fs.readFileSync(path.join(dest, 'alpha', 'references', 'r.md'), 'utf8'), 'ref');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dest, LOCK_FILE), 'utf8')).skills.alpha.source, 'dev/alpha');
  assert.match(copySkills(found, dest).skipped.find((x) => x.name === 'alpha').reason, /already installed/);
  process.env.HIERIES_CONFIG_DIR && fs.cpSync(path.join(dest, 'alpha'), path.join(process.env.HIERIES_CONFIG_DIR, 'skills', 'alpha'), { recursive: true });
  removeSkill('alpha');
  assert.equal(fs.existsSync(path.join(process.env.HIERIES_CONFIG_DIR, 'skills', 'alpha')), false);
});

test('parseFrontmatter reads YAML block and folded descriptions', async () => {
  const { parseFrontmatter } = await import('../src/commands.js');
  const folded = parseFrontmatter('---\nname: ts\ndescription: >-\n  TypeScript expert.\n  Use for types.\nother: x\n---\nbody');
  assert.equal(folded.meta.description, 'TypeScript expert. Use for types.');
  assert.equal(folded.meta.other, 'x');
  assert.equal(folded.body, 'body');
  assert.equal(parseFrontmatter('---\ndescription: |\n  line one\n  line two\n---\n').meta.description, 'line one\nline two');
  assert.equal(parseFrontmatter('---\nname: "quoted"\n---\n').meta.name, 'quoted');
});

test('compaction: split point never starts the kept tail on a tool message', async () => {
  const { splitPoint } = await import('../src/compact.js');
  const big = 'x'.repeat(400); // ~100 tokens each
  const msgs = [
    { role: 'system', content: 's' },
    { role: 'user', content: big },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: big },
    { role: 'assistant', content: '', tool_calls: [{ id: 'b', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'b', content: big },
  ];
  const i = splitPoint(msgs, 250);
  assert.equal(msgs[i].role, 'assistant');
  assert.ok(i >= 2);
  assert.equal(splitPoint(msgs, 10), msgs.length); // nothing small enough to keep
});

test('compaction: replaces older history with a summary and keeps recent messages', async () => {
  const { compactHistory } = await import('../src/compact.js');
  const http = await import('node:http');
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'SUMMARY: built the page' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const provider = { id: 'test', name: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' };
  const filler = 'y'.repeat(4000);
  const session = {
    provider, providers: { test: provider }, settings: {}, model: 'm', maxTokens: 1000, contextWindow: 10_000, todos: [],
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'build a page' },
      { role: 'assistant', content: filler },
      { role: 'user', content: 'more ' + filler },
      { role: 'assistant', content: 'recent reply' },
      { role: 'user', content: 'latest question' },
    ],
  };
  try {
    const r = await compactHistory(session);
    assert.ok(r && r.after < r.before);
    assert.equal(session.messages[0].content, 'sys');
    assert.match(session.messages[1].content, /SUMMARY: built the page/);
    assert.equal(session.messages.at(-1).content, 'latest question');
    for (let k = 1; k < session.messages.length; k++) assert.notEqual(session.messages[k].role === 'user' && session.messages[k - 1].role === 'user', true);
  } finally { server.close(); }
});

test('agent: runs past 25 steps and auto-compacts when the context fills up', async () => {
  const { runTurn } = await import('../src/agent.js');
  const http = await import('node:http');
  let toolSteps = 0, summaries = 0;
  const sse = (res, delta) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const p = JSON.parse(body);
      if (!p.tools) { summaries++; return sse(res, { content: 'summary of work so far' }); }
      if (toolSteps < 30) {
        toolSteps++;
        return sse(res, { tool_calls: [{ index: 0, id: `c${toolSteps}`, function: { name: 'read_file', arguments: JSON.stringify({ path: 'big.txt' }) } }] });
      }
      sse(res, { content: 'all done' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(project, 'big.txt'), 'line of text\n'.repeat(300));
  const provider = { id: 'test', name: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' };
  const session = {
    // Clearing old tool output is off here so the context really fills up and compaction runs.
    cwd: project, provider, providers: { test: provider }, settings: { pruneToolResults: false }, model: 'm', maxTokens: 1000,
    contextWindow: 20_000, todos: [], readRoots: [],
    permissions: { mode: 'auto', allow: new Set(), deny: new Set(), always: new Set() },
    messages: [{ role: 'system', content: 'sys' }],
  };
  const events = [];
  try {
    const stats = await quiet(() => runTurn(session, 'read big.txt many times', { emit: (e) => events.push(e) }));
    assert.equal(toolSteps, 30);
    assert.equal(stats.result, 'all done');
    assert.ok(summaries >= 1, 'expected at least one compaction');
    assert.ok(events.some((e) => e.type === 'compacted'));
    assert.ok(!events.some((e) => e.type === 'notice' && /stopped after/.test(e.text)));
  } finally { server.close(); }
});

test('move_file moves a file, refuses to overwrite, and lists imports to fix', async () => {
  const dir = path.join(project, 'mv');
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'blog-api.ts'), "import { api } from './api'\nexport const x = 1\n");
  fs.writeFileSync(path.join(dir, 'page.tsx'), "import { x } from './lib/blog-api'\n");
  const r = await runTool('move_file', { from: 'mv/lib/blog-api.ts', to: 'mv/services/api/blogs/blogs.api.ts' }, ctx());
  assert.ok(!r.isError, r.result);
  assert.ok(fs.existsSync(path.join(dir, 'services', 'api', 'blogs', 'blogs.api.ts')));
  assert.ok(!fs.existsSync(path.join(dir, 'lib', 'blog-api.ts')));
  assert.match(r.result, /mv[\\/]page\.tsx:1/);
  assert.match(r.result, /Relative imports inside the moved file/);
  fs.writeFileSync(path.join(dir, 'other.ts'), 'x');
  const clash = await runTool('move_file', { from: 'mv/other.ts', to: 'mv/page.tsx' }, ctx());
  assert.ok(clash.isError);
  const out = await runTool('move_file', { from: 'mv/other.ts', to: '../escape.ts' }, ctx());
  assert.ok(out.isError);
});

test('list_dir with depth shows a tree and skips node_modules contents', async () => {
  const dir = path.join(project, 'tree');
  fs.mkdirSync(path.join(dir, 'src', 'modules', 'blog'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'modules', 'blog', 'blog.service.ts'), '');
  const r = await runTool('list_dir', { path: 'tree', depth: 4 }, ctx());
  assert.match(r.result, /^src\/\n  modules\/\n    blog\/\n      blog\.service\.ts/m);
  assert.match(r.result, /node_modules\/  \(contents not shown\)/);
  assert.doesNotMatch(r.result, /pkg/);
});

test('project-architecture skill is bundled and loads with its references', async () => {
  const { loadSkills, renderSkill } = await import('../src/skills.js');
  const skill = loadSkills(project).get('project-architecture');
  assert.ok(skill, 'skill not found');
  const text = renderSkill(skill);
  assert.match(text, /restructure-playbook\.md/);
  assert.match(text, /references\/express-api\.md/);
});

test('fileSuggestions lists folders first, narrows by name, and stays inside the project', async () => {
  const { fileSuggestions } = await import('../src/suggest.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-fs-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'a.md'), '');
  fs.writeFileSync(path.join(dir, 'src', 'api.js'), '');
  fs.writeFileSync(path.join(dir, 'src', 'zap.js'), '');
  assert.deepEqual(fileSuggestions(dir, '').map((x) => x.name), ['src/', 'a.md']);
  assert.deepEqual(fileSuggestions(dir, 'src/').map((x) => x.name), ['src/api.js', 'src/zap.js']);
  assert.deepEqual(fileSuggestions(dir, 'src/ap').map((x) => x.name), ['src/api.js', 'src/zap.js']); // starts-with first, then contains
  assert.deepEqual(fileSuggestions(dir, 'src/z').map((x) => x.name), ['src/zap.js']);
  assert.deepEqual(fileSuggestions(dir, '../'), []);
  assert.deepEqual(fileSuggestions(dir, 'nope/'), []);
});

test('an @folder/ mention attaches what is inside the folder', async () => {
  const { prepareInput } = await import('../src/session.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-fm-'));
  fs.mkdirSync(path.join(dir, 'src', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'api.js'), '');
  const r = prepareInput({ cwd: dir }, 'what is in @src/ ?');
  assert.match(r.content, /<folder path="src">\nlib\/\napi\.js\n<\/folder>/);
  assert.deepEqual(r.notes, ['Attached src/ (folder, 2 entries)']);
});

test('/btw asks with a copy of the history, closing tool calls that are still running', async () => {
  const { asideMessages, BTW_INSTRUCTION, IN_PROGRESS } = await import('../src/btw.js');
  const history = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'build it' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'run_command', arguments: '{}' } }, { id: 't2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 't1', content: 'done' },
  ];
  const m = asideMessages(history, 'what port?');
  assert.equal(history.length, 4); // the real history is untouched
  assert.deepEqual(m.slice(4, 5), [{ role: 'tool', tool_call_id: 't2', content: 'Still running (the main task is in progress).' }]);
  assert.deepEqual(m.slice(-2), [{ role: 'assistant', content: IN_PROGRESS }, { role: 'user', content: `<btw>what port?</btw>\n${BTW_INSTRUCTION}` }]);
  // Before the reply starts, the waiting request also gets the stand-in, so only the side question is answered.
  const early = asideMessages(history.slice(0, 2), 'q');
  assert.deepEqual(early.map((x) => x.role), ['system', 'user', 'assistant', 'user']);
  // After a finished reply, nothing is added in between.
  const after = asideMessages([...history.slice(0, 2), { role: 'assistant', content: 'done' }], 'q');
  assert.deepEqual(after.map((x) => x.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(after[2].content, 'done');
});

test('isNewlineKey: Shift+Enter encodings, Alt+Enter and Ctrl+J; not plain Enter', async () => {
  const { isNewlineKey } = await import('../src/suggest.js');
  assert.equal(isNewlineKey('\x1b[13;2u', { sequence: '\x1b[13;2u' }), true);
  assert.equal(isNewlineKey('\x1b[27;2;13~', { sequence: '\x1b[27;2;13~' }), true);
  assert.equal(isNewlineKey('\r', { name: 'return', meta: true, sequence: '\x1b\r' }), true);
  assert.equal(isNewlineKey('\n', { name: 'enter', sequence: '\n' }), true);
  assert.equal(isNewlineKey('\r', { name: 'return', sequence: '\r' }), false);
});

test('models saved in settings.models join their provider\'s list', async () => {
  const { getProviders, resolveModel } = await import('../src/providers.js');
  const ps = getProviders({ models: ['nvidia:meta/llama-4-maverick', 'groq:llama-3.3-70b-versatile', 'nope:x'] });
  assert.deepEqual(ps.nvidia.models.slice(-1), ['meta/llama-4-maverick']);
  assert.ok(ps.nvidia.models.includes('moonshotai/kimi-k3.1-pro')); // the pinned ones stay
  assert.deepEqual(ps.groq.models, ['llama-3.3-70b-versatile']);
  assert.equal(resolveModel('meta/llama-4-maverick', ps).provider.id, 'nvidia');
  assert.equal(getProviders({}).nvidia.models.includes('meta/llama-4-maverick'), false); // nothing leaks between calls
});

test('login: saves, applies, masks and removes keys', async () => {
  const auth = await import('../src/auth.js');
  const { getProviders } = await import('../src/providers.js');
  assert.ok(auth.CREDENTIALS_FILE.startsWith(path.join(tmp, 'home')));
  assert.deepEqual(auth.loadCredentials(), {});

  auth.saveKey('NVIDIA_API_KEY_TESTLOGIN', 'nvapi-1234567890abcd');
  auth.saveKey('TAVILY_API_KEY_TESTLOGIN', 'tvly-xyz');
  assert.equal(auth.loadCredentials().NVIDIA_API_KEY_TESTLOGIN, 'nvapi-1234567890abcd');
  if (process.platform !== 'win32') assert.equal(fs.statSync(auth.CREDENTIALS_FILE).mode & 0o777, 0o600);

  process.env.TAVILY_API_KEY_TESTLOGIN = 'from-env';
  auth.applyCredentials();
  assert.equal(process.env.NVIDIA_API_KEY_TESTLOGIN, 'nvapi-1234567890abcd');
  assert.equal(process.env.TAVILY_API_KEY_TESTLOGIN, 'from-env', 'real environment variables win');
  assert.ok(getProviders({})['nvidia-testlogin']?.available, 'a saved extra NVIDIA key becomes a provider');

  assert.equal(auth.maskKey('nvapi-1234567890abcd'), 'nvapi-…abcd');
  assert.equal(auth.maskKey('short'), '••••');

  assert.deepEqual(auth.removeKeys('TAVILY_API_KEY_TESTLOGIN'), ['TAVILY_API_KEY_TESTLOGIN']);
  assert.deepEqual(auth.removeKeys(), ['NVIDIA_API_KEY_TESTLOGIN']);
  assert.ok(!fs.existsSync(auth.CREDENTIALS_FILE), 'logging out of everything deletes the file');
  delete process.env.NVIDIA_API_KEY_TESTLOGIN;
  delete process.env.TAVILY_API_KEY_TESTLOGIN;
});

test('login: targets', async () => {
  const { loginTarget } = await import('../src/auth.js');
  const { getProviders } = await import('../src/providers.js');
  const p = getProviders({});
  assert.equal(loginTarget(undefined, p).keyEnv, 'NVIDIA_API_KEY');
  assert.equal(loginTarget('groq', p).keyEnv, 'GROQ_API_KEY');
  assert.equal(loginTarget('nvidia-work-2', p).keyEnv, 'NVIDIA_API_KEY_WORK_2');
  assert.equal(loginTarget('tavily', p).keyEnv, 'TAVILY_API_KEY');
  assert.equal(loginTarget('ollama', p), null, 'local providers need no login');
  assert.equal(loginTarget('nope', p), null);
});

test('Claude-style .claude/agents are loaded: tools mapped, write access inferred', async () => {
  const { loadAgentTypes } = await import('../src/agents.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-claude-agents-'));
  const claudeDir = path.join(dir, '.claude', 'agents');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'claude-cv-engineer.md'), [
    '---',
    'name: claude-cv-engineer',
    'description: ' + 'A very long description. '.repeat(40),
    'tools: Read, Write, Edit, Bash, Glob, Grep',
    'model: sonnet',
    '---',
    'You are a computer vision engineer.',
  ].join('\n'));
  fs.writeFileSync(path.join(claudeDir, 'reader.md'), [
    '---',
    'name: reader',
    'description: Reads files only.',
    'tools: Read, Glob, Grep',
    '---',
    'You read and report.',
  ].join('\n'));

  const types = loadAgentTypes(dir, { agents: { readClaudeDirs: false } });
  assert.ok(!types.has('claude-cv-engineer'), 'off with readClaudeDirs: false');

  const on = loadAgentTypes(dir);
  const cv = on.get('claude-cv-engineer');
  assert.ok(cv, 'Claude-style agent loaded');
  assert.equal(cv.rank, 'infantry');
  assert.equal(cv.access, 'write', 'Write/Edit in tools means write access');
  assert.deepEqual(cv.tools, ['read_file', 'write_file', 'edit_file', 'run_command', 'search'], 'Claude tool names mapped');
  assert.ok(cv.description.length <= 301, 'description truncated');
  assert.match(cv.prompt, /computer vision engineer/);
  assert.equal(on.get('reader').access, 'read', 'no Write/Edit means read-only');
});

test('/<agent-name> expands to a delegation prompt; built-ins and unknown names do not', async () => {
  const { expandSlash } = await import('../src/session.js');
  const { loadAgentTypes } = await import('../src/agents.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-slash-agent-'));
  fs.mkdirSync(path.join(dir, '.hierieschat', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.hierieschat', 'agents', 'reviewer.md'), [
    '---',
    'name: reviewer',
    'rank: infantry',
    'access: write',
    'description: Reviews a change for bugs.',
    '---',
    'You review code.',
  ].join('\n'));
  const session = { cwd: dir, commands: new Map(), skills: new Map(), agentTypes: loadAgentTypes(dir, { agents: { readClaudeDirs: false } }) };

  const r = expandSlash(session, '/reviewer fix the login bug');
  assert.equal(r.kind, 'agent');
  assert.match(r.text, /send_infantry with type "reviewer" and access "write"/);
  assert.match(r.text, /Task: fix the login bug/);

  const noTask = expandSlash(session, '/reviewer');
  assert.equal(noTask.kind, 'agent');
  assert.match(noTask.text, /without a task/);

  assert.equal(expandSlash(session, '/cavalry do it'), null, 'built-in types are not slash commands');
  assert.equal(expandSlash(session, '/nope do it'), null);
});

test('Claude-style .claude/commands are loaded and win over ~/.claude but lose to .hierieschat', async () => {
  const { loadCustomCommands } = await import('../src/commands.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-claude-cmds-'));
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(home, '.claude', 'commands'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.claude', 'commands', 'git'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.hierieschat', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'commands', 'shared.md'), '---\ndescription: user claude\n---\nuser claude body');
  fs.writeFileSync(path.join(dir, '.claude', 'commands', 'shared.md'), '---\ndescription: project claude\n---\nproject claude body');
  fs.writeFileSync(path.join(dir, '.claude', 'commands', 'git', 'commit.md'), '---\ndescription: commit\n---\ncommit body');
  fs.writeFileSync(path.join(dir, '.hierieschat', 'commands', 'shared.md'), '---\ndescription: mine\n---\nmine body');

  const map = loadCustomCommands(dir, { commands: { readClaudeDirs: false } });
  assert.equal(map.get('shared').scope, 'project', 'off with readClaudeDirs: false: only .hierieschat remains');

  const on = loadCustomCommands(dir);
  assert.equal(on.get('shared').description, 'mine', '.hierieschat wins over .claude');
  assert.equal(on.get('git:commit').description, 'commit', 'sub-folders namespace the name');
  assert.equal(on.get('git:commit').scope, '.claude (project)');

  const off = loadCustomCommands(dir, { commands: { readClaudeDirs: false } });
  assert.equal(off.get('git:commit'), undefined);
});

test('expandCommand runs Claude-style !`command` dynamic context', async () => {
  const { expandCommand } = await import('../src/commands.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-cmd-eval-'));
  const cmd = { body: 'Status: !`node -e "console.log(1+1)"` and $ARGUMENTS' };
  const out = expandCommand(cmd, 'extra', dir);
  assert.match(out, /Status: 2 and extra/);
  assert.match(out, /extra/);
  const bad = expandCommand({ body: '!`exit 3`' }, '', dir);
  assert.match(bad, /command failed/);
});

test('loadSettings reads Claude-style settings files, with the project ones winning', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-claude-settings-'));
  const claudeDir = path.join(dir, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(path.join(dir, '.hierieschat'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'settings.local.json'), JSON.stringify({
    hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo hi' }] }] },
  }));
  fs.writeFileSync(path.join(dir, '.hierieschat', 'settings.json'), JSON.stringify({ maxTurns: 42 }));
  const { loadSettings } = await import('../src/config.js');
  const s = loadSettings(dir);
  assert.equal(s.maxTurns, 42);
  assert.equal(s.hooks?.PostToolUse?.[0]?.matcher, 'Edit', 'Claude-style hooks come through');
  assert.ok(s._sources.some((f) => f.includes('.claude')));
});

test('parseComponentSpec detects the kind from an npx line or a bare list', async () => {
  const { parseComponentSpec } = await import('../src/skillinstall.js');
  assert.deepEqual(parseComponentSpec('npx claude-code-templates@latest --command git-workflow/commit'), { kind: 'command', specs: ['git-workflow/commit'] });
  assert.deepEqual(parseComponentSpec('--mcp filesystem/filesystem-access,github/github-mcp'), { kind: 'mcp', specs: ['filesystem/filesystem-access', 'github/github-mcp'] });
  assert.deepEqual(parseComponentSpec('npx claude-code-templates@latest --hook git-workflow/smart-commit'), { kind: 'hook', specs: ['git-workflow/smart-commit'] });
  assert.deepEqual(parseComponentSpec('development/senior-backend'), { kind: 'skill', specs: ['development/senior-backend'] });
  assert.throws(() => parseComponentSpec('--command ../escape'), /not a valid component path/);
});

test('ask_user: validates, answers via ctx.askQuestions / ctx.request, cancels, and never hangs non-interactively', async () => {
  const { questionRequest, enabledToolSchemas } = await import('../src/tools.js');
  const { decide } = await import('../src/permissions.js');
  const qs = [{ question: 'Pick?', header: 'ThisHeaderIsWayTooLong', multiSelect: false, options: [{ label: 'A' }, { label: 'B', description: 'bee' }] },
    { question: 'Many?', header: 'M', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] }];
  assert.ok(enabledToolSchemas({ deny: new Set() }).some((t) => t.function.name === 'ask_user'));
  assert.equal(decide('plan', 'ask_user'), 'allow');
  assert.equal(decide('manual', 'ask_user'), 'allow');
  const r = questionRequest(qs);
  assert.equal(r.type, 'question_request');
  assert.match(r.id, /^ask_/);

  let seen;
  const hook = { ...ctx(), askQuestions: async (q) => { seen = q; return { answers: [{ selected: [], other: 'mine' }, { selected: ['X', 'Y'], other: null }] }; } };
  const ok = await runTool('ask_user', { questions: qs }, hook);
  assert.equal(seen[0].header.length, 12);
  assert.equal(ok.result, 'The user answered:\n"Pick?" = "mine"\n"Many?" = "X, Y"');

  const viaRequest = { ...ctx(), request: async (req) => { assert.equal(req.type, 'question_request'); return { answers: [{ selected: ['B'], other: null }, { selected: ['Y'], other: null }] }; } };
  assert.match((await runTool('ask_user', { questions: qs }, viaRequest)).result, /"Pick\?" = "B"/);

  const cancelled = await runTool('ask_user', { questions: qs }, { ...ctx(), askQuestions: async () => ({ cancelled: true }) });
  assert.match(cancelled.result, /dismissed/);
  assert.ok(!cancelled.isError);

  const none = await runTool('ask_user', { questions: qs }, ctx());
  assert.match(none.result, /cannot ask/i);

  const bad = await runTool('ask_user', { questions: [{ question: 'q', header: 'h', multiSelect: false, options: [{ label: 'only' }] }] }, hook);
  assert.equal(bad.isError, true);
  assert.equal((await runTool('ask_user', { questions: [] }, hook)).isError, true);
  const many = Array.from({ length: 6 }, () => qs[0]);
  await runTool('ask_user', { questions: many }, hook);
  assert.equal(seen.length, 4);
});

test('bundled commands and agents load at the lowest priority', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-bundled-'));
  const { loadCustomCommands } = await import('../src/commands.js');
  const { loadAgentTypes } = await import('../src/agents.js');
  const settings = { commands: { readClaudeDirs: false }, agents: { readClaudeDirs: false } };
  const cmds = loadCustomCommands(dir, settings);
  for (const n of ['commit', 'finish', 'todo', 'cv']) assert.equal(cmds.get(n)?.scope, 'bundled', n);
  const cv = loadAgentTypes(dir, settings).get('computer-vision-engineer');
  assert.deepEqual([cv.scope, cv.rank, cv.access], ['bundled', 'infantry', 'write']);
  // A project file of the same name wins over the bundled one.
  fs.mkdirSync(path.join(dir, '.hierieschat', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.hierieschat', 'commands', 'todo.md'), 'mine');
  assert.equal(loadCustomCommands(dir, settings).get('todo').scope, 'project');
});

test('context overflow: NVIDIA NIM / vLLM errors are recognized and their sizes learned', async () => {
  const { isContextOverflow, overflowSizes, learnFromOverflow, currentTokens, shouldCompact } = await import('../src/compact.js');
  const nim = new Error('NVIDIA NIM: The decoder prompt (length 1119382) is longer than the maximum model length of 1048576. Make sure that `max_model_len` is no smaller than the number of text tokens plus multimodal tokens.');
  assert.ok(isContextOverflow(nim));
  assert.deepEqual(overflowSizes(nim), { window: 1048576, prompt: 1119382 });
  assert.deepEqual(overflowSizes(new Error("This model's maximum context length is 32768 tokens. However, you requested 40000 tokens (35000 in the messages, 5000 in the completion).")), { window: 32768, prompt: 35000 });
  assert.deepEqual(overflowSizes(new Error('prompt is too long: 210000 tokens > 200000 maximum')), { window: 200000, prompt: 210000 });

  // The estimate said ~half of what NIM counted: after the error, checks use the real figures.
  const messages = [{ role: 'system', content: 'sys' }];
  for (let i = 0; i < 6; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(400_000) });
  const session = { messages, settings: {} };
  learnFromOverflow(session, nim, 600_000);
  assert.equal(session.contextWindow, 1048576);
  assert.ok(session.tokenRatio > 1.8);
  assert.ok(currentTokens(session) >= 1119382);
  assert.ok(await shouldCompact(session));
});

test('context estimate counts images and leaves room for max_tokens', async () => {
  const { estimateTokens, IMAGE_TOKENS, shouldCompact } = await import('../src/compact.js');
  const plain = estimateTokens([{ role: 'user', content: 'look' }]);
  const withImages = estimateTokens([{ role: 'user', content: 'look', images: [{ path: '/a.png' }, { path: '/b.png' }] }]);
  assert.ok(withImages - plain >= 2 * IMAGE_TOKENS - 20);
  // 128k window, 64k replies: 80% (102k) of history plus a 64k reply would not fit, so compact at 64k.
  const messages = [{ role: 'system', content: 's' }];
  for (let i = 0; i < 4; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: 'y'.repeat(70_000) });
  assert.ok(await shouldCompact({ messages, settings: {}, contextWindow: 128_000, maxTokens: 65_536 }));
  assert.ok(!(await shouldCompact({ messages, settings: {}, contextWindow: 128_000, maxTokens: 8_192 })));
});

test('compaction: a summary request that overflows is retried with a shorter transcript', async () => {
  const { compactHistory } = await import('../src/compact.js');
  const http = await import('node:http');
  const sizes = [];
  let limit = 100_000; // characters of request body the fake NIM accepts
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      sizes.push(body.length);
      if (body.length > limit) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: `The decoder prompt (length ${Math.round(body.length / 3)}) is longer than the maximum model length of 40000.` } }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'SUMMARY' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const provider = { id: 'test', name: 'Test', baseUrl, apiKey: 'k', available: true, models: ['m'] };
  const filler = 'z'.repeat(400_000);
  const fresh = (extra = {}) => ({
    provider, providers: { test: provider }, settings: {}, model: 'm', maxTokens: 1000, contextWindow: 1_000_000, todos: [],
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'build a page' },
      { role: 'assistant', content: filler },
      { role: 'user', content: 'more ' + filler },
      { role: 'assistant', content: 'recent reply' },
      { role: 'user', content: 'latest question' },
    ],
    ...extra,
  });
  try {
    // Main model: the first try is refused, the second fits, and the real window is kept.
    const events = [];
    const s1 = fresh();
    const r = await quiet(() => compactHistory(s1, { emit: (e) => events.push(e) }));
    assert.ok(r && r.after < r.before);
    assert.equal(sizes.length, 2);
    assert.ok(sizes[1] < limit && sizes[1] < sizes[0]);
    assert.equal(s1.contextWindow, 40000);
    assert.match(s1.messages[1].content, /SUMMARY/);
    assert.ok(events.some((e) => e.type === 'notice' && /too long/.test(e.text)));

    // An auxModel with a smaller declared window gets a transcript sized for it from the start.
    sizes.length = 0;
    const small = { ...provider, id: 'small', contextWindows: { tiny: 20_000 }, models: ['tiny'] };
    const s2 = fresh({ providers: { test: provider, small }, settings: { auxModel: 'small:tiny' } });
    await quiet(() => compactHistory(s2));
    assert.equal(sizes.length, 1);
    assert.ok(sizes[0] < 60_000);

    // A summarizer that never fits: give up after a bounded number of tries, with the provider's error.
    sizes.length = 0;
    limit = 0;
    await assert.rejects(quiet(() => compactHistory(fresh())), /maximum model length/);
    assert.ok(sizes.length >= 2 && sizes.length <= 4);
  } finally { server.close(); }
});
