// The HieriesCode web server: security checks, the event stream, approvals over HTTP, interrupt,
// and API keys. A fake model server stands in for the provider, so these run offline.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-server-'));
process.env.HIERIES_CONFIG_DIR = path.join(tmp, 'home'); // must be set before the modules load
process.env.NO_COLOR = '1';
delete process.env.TEST_API_KEY;
const project = path.join(tmp, 'project');
fs.mkdirSync(project);

const { startServer, TOKEN_HEADER } = await import('../src/server.js');
const { CREDENTIALS_FILE } = await import('../src/auth.js');

// ── A fake OpenAI-compatible provider ──────────────────────────────────────
// Each chat request takes the next scripted reply. GET /models checks the key.
const GOOD_KEY = 'sk-test-good-key-1234567890';
let script = [];
let hold = null; // when set, chat requests wait for this promise (to test interrupt)
let lastChat = null; // the last chat request's body
const model = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.endsWith('/models')) {
    const ok = req.headers.authorization === `Bearer ${GOOD_KEY}`;
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(ok ? { data: [{ id: 'm' }] } : { error: 'bad key' }));
  }
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', async () => {
    try { lastChat = JSON.parse(body); } catch { /* not JSON */ }
    if (hold) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': wait\n\n'); await hold; return res.end(); }
    const delta = script.shift() ?? { content: 'done' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunks = delta.content
      ? delta.content.split(' ').map((w, i, a) => ({ content: w + (i < a.length - 1 ? ' ' : '') }))
      : [delta];
    for (const d of chunks) res.write(`data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    res.end();
  });
});
const call = (id, name, args) => ({ tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] });

let srv, base, settings;
before(async () => {
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${model.address().port}`;
  settings = {
    // Scripted replies: no extra self-review request after turns that change files (agent.test.js covers it).
    provider: 'test', model: 'test:m', autoThinking: false, thinking: false, selfReview: false,
    providers: {
      test: { type: 'openai-compatible', name: 'Test', baseUrl, apiKey: 'k', defaultModel: 'm', models: ['m'] },
      keyed: { type: 'openai-compatible', name: 'Keyed', baseUrl, keyEnv: 'TEST_API_KEY', defaultModel: 'm', models: ['m'] },
    },
  };
  srv = await startServer({ cwd: project, settings });
  base = `http://127.0.0.1:${srv.port}`;
});
after(async () => { await srv?.close(); model.close(); });

const api = (p, { method = 'GET', body, token = srv.token, headers = {} } = {}) => fetch(base + p, {
  method,
  headers: { ...(token ? { [TOKEN_HEADER]: token } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
});
const json = async (p, opts) => { const r = await api(p, opts); return { status: r.status, body: await r.json(), text: null }; };

/** Read the session's event stream; resolves events until `until(event)` is true. */
async function collect(sessionId, until, { timeout = 10_000, query = '', token = srv.token, port = srv.port } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const r = await fetch(`http://127.0.0.1:${port}/api/events?session=${sessionId}${query}`, { headers: { [TOKEN_HEADER]: token } });
  assert.equal(r.status, 200);
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const events = [];
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), new Promise((_, rej) => ctl.signal.addEventListener('abort', () => rej(new Error(`timed out; saw ${events.map((e) => e.type).join(',')}`))))]);
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        if (!data) continue;
        const e = JSON.parse(data);
        events.push(e);
        if (until(e, events)) return events;
      }
    }
  } finally { clearTimeout(timer); reader.cancel().catch(() => {}); }
  return events;
}

const newSession = async (body = {}) => (await json('/api/sessions', { method: 'POST', body })).body;

// ── Security ───────────────────────────────────────────────────────────────
test('binds to 127.0.0.1 only and refuses any other host', async () => {
  assert.equal(srv.server.address().address, '127.0.0.1');
  await assert.rejects(startServer({ host: '0.0.0.0', cwd: project, settings }), /only listens on 127\.0\.0\.1/);
});

test('every API call needs the token', async () => {
  assert.equal((await api('/api/health', { token: null })).status, 401);
  assert.equal((await api('/api/health', { token: 'wrong' })).status, 401);
  assert.equal((await api('/api/health', { token: srv.token + 'x' })).status, 401);
  assert.equal((await api('/api/sessions', { method: 'POST', body: {}, token: null })).status, 401);
  assert.equal((await api('/api/health')).status, 200);
});

test('a wrong Host or Origin is rejected, even with the token', async () => {
  const raw = (headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: srv.port, path: '/api/health', headers: { [TOKEN_HEADER]: srv.token, ...headers } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(await raw({ Host: `evil.example:${srv.port}` }), 403); // DNS rebinding
  assert.equal(await raw({ Host: '127.0.0.1:1' }), 403);
  assert.equal(await raw({ Origin: 'http://evil.example' }), 403);
  assert.equal(await raw({ Origin: `http://127.0.0.1:${srv.port + 1}` }), 403);
  assert.equal(await raw({ Origin: `http://localhost:${srv.port}` }), 200);
  assert.equal(await raw({ Host: `localhost:${srv.port}` }), 200);
});

test('POST bodies must be JSON (a plain form cannot drive the API)', async () => {
  const r = await api('/api/sessions', { method: 'POST', headers: { 'content-type': 'text/plain' } });
  assert.equal(r.status, 201); // an empty body is fine
  const r2 = await fetch(base + '/api/sessions', { method: 'POST', headers: { [TOKEN_HEADER]: srv.token, 'content-type': 'application/x-www-form-urlencoded' }, body: 'mode=ultracode' });
  assert.equal(r2.status, 415);
});

test('the page is served without the token, with a strict CSP; paths cannot escape the build folder', async () => {
  const dist = path.join(tmp, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>HieriesCode</title>');
  fs.writeFileSync(path.join(dist, 'assets', 'a.js'), 'console.log(1)');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'nope');
  const s = await startServer({ cwd: project, settings, distDir: dist });
  try {
    const page = await fetch(`http://127.0.0.1:${s.port}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(await page.text(), /HieriesCode/);
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/assets/a.js`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/some/route`)).status, 200); // the app handles it
    const esc = await fetch(`http://127.0.0.1:${s.port}/..%2fsecret.txt`);
    assert.notEqual(esc.status, 200);
    assert.ok(!(await esc.text()).includes('nope'));
  } finally { await s.close(); }
});

// ── Turns and events ───────────────────────────────────────────────────────
test('a prompt streams its events in order and ends with turn_end', async () => {
  script = [{ content: 'Hello there from the fake model' }];
  const s = await newSession();
  assert.equal(s.model, 'test:m');
  const done = collect(s.id, (e) => e.type === 'turn_end');
  const p = await json(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'hi' } });
  assert.equal(p.status, 202);
  const events = await done;
  const types = events.map((e) => e.type);
  assert.equal(types[0], 'turn_start');
  assert.ok(types.indexOf('request_start') < types.indexOf('text_delta'));
  assert.ok(types.indexOf('text_delta') < types.indexOf('reply_end'));
  assert.equal(types.at(-1), 'turn_end');
  const seqs = events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(new Set(seqs).size, seqs.length);
  assert.equal(events.filter((e) => e.type === 'text_delta').map((e) => e.text).join(''), 'Hello there from the fake model');
});

test('a reconnecting page replays the events it missed', async () => {
  script = [{ content: 'one two' }];
  const s = await newSession();
  await Promise.all([collect(s.id, (e) => e.type === 'turn_end'), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'x' } })]);
  const again = await collect(s.id, (e) => e.type === 'turn_end');
  assert.equal(again[0].type, 'turn_start');
  const r = await api(`/api/events?session=${s.id}&after=${again.at(-1).seq}`);
  const reader = r.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  reader.cancel();
  assert.doesNotMatch(first, /data:/); // nothing newer than the last event
});

test('a page behind the replay buffer gets a full transcript resync', async () => {
  // A tiny replay buffer (4 events) so one turn rotates past it, like a long chat does.
  const small = await startServer({ cwd: project, settings, replay: 4 });
  try {
    const tok = { [TOKEN_HEADER]: small.token };
    const post = async (p, body) => (await fetch(`http://127.0.0.1:${small.port}${p}`, { method: 'POST', headers: { ...tok, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    const s = await post('/api/sessions', {});
    script = [{ content: 'one two three four five' }];
    await Promise.all([
      collect(s.id, (e) => e.type === 'turn_end', { token: small.token, port: small.port }),
      post(`/api/sessions/${s.id}/prompt`, { text: 'hi' }),
    ]);
    // Reconnect from before the oldest kept event: the server must rebuild the whole transcript
    // instead of silently missing the older events.
    const events = await collect(s.id, (e) => e.type === 'turn_end', { token: small.token, port: small.port, query: '&after=1' });
    assert.deepEqual(events.map((e) => e.type), ['transcript_reset', 'turn_start', 'text_delta', 'reply_end', 'turn_end']);
    assert.equal(events[1].text, 'hi');
    assert.equal(events[2].text, 'one two three four five');
  } finally { await small.close(); }
});

test('a second prompt while one runs is refused; empty prompts are refused', async () => {
  const s = await newSession();
  assert.equal((await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: '  ' } })).status, 400);
  let release;
  hold = new Promise((r) => { release = r; });
  try {
    assert.equal((await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'a' } })).status, 202);
    assert.equal((await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'b' } })).status, 409);
  } finally {
    hold = null; release();
    await api(`/api/sessions/${s.id}/interrupt`, { method: 'POST', body: { force: true } });
  }
});

test('a permission request waits for /answer, then the turn resumes', async () => {
  script = [call('w1', 'write_file', { path: 'from-web.txt', content: 'hi' }), { content: 'written' }];
  const s = await newSession({ mode: 'manual' });
  const stream = collect(s.id, (e) => e.type === 'permission_request');
  await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'write it' } });
  const req = (await stream).at(-1);
  assert.equal(req.tool, 'write_file');
  assert.equal(req.title, 'Create file');
  assert.deepEqual({ ...req.preview }, { kind: 'write', path: 'from-web.txt', exists: false, startLine: 1, lines: ['hi'], total: 1 });
  assert.equal(req.question, 'Do you want to create from-web.txt?');
  assert.equal(req.subject, 'from-web.txt');
  assert.deepEqual(req.options.map((o) => o.id), ['yes', 'always', 'no']);
  assert.doesNotMatch(JSON.stringify(req), /\x1b\[/); // data, not coloured strings
  assert.ok(!fs.existsSync(path.join(project, 'from-web.txt')), 'nothing written before the answer');

  const open = (await json(`/api/sessions/${s.id}`)).body;
  assert.equal(open.pending[0].id, req.id);
  assert.equal((await api(`/api/sessions/${s.id}/answer`, { method: 'POST', body: { id: req.id, choice: 'maybe' } })).status, 400);
  assert.equal((await api(`/api/sessions/${s.id}/answer`, { method: 'POST', body: { id: 'nope', choice: 'yes' } })).status, 404);

  const rest = collect(s.id, (e) => e.type === 'turn_end');
  assert.equal((await api(`/api/sessions/${s.id}/answer`, { method: 'POST', body: { id: req.id, choice: 'yes' } })).status, 200);
  const events = await rest;
  assert.ok(events.some((e) => e.type === 'request_closed' && e.id === req.id && e.choice === 'yes'));
  assert.equal(fs.readFileSync(path.join(project, 'from-web.txt'), 'utf8'), 'hi');
  assert.equal((await api(`/api/sessions/${s.id}/answer`, { method: 'POST', body: { id: req.id, choice: 'yes' } })).status, 404);
});

test('answering "no" with feedback passes it to the model', async () => {
  script = [call('r1', 'run_command', { command: 'rm -rf build' }), { content: 'ok' }];
  const s = await newSession({ mode: 'manual' });
  const stream = collect(s.id, (e) => e.type === 'permission_request');
  await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'clean' } });
  const req = (await stream).at(-1);
  assert.deepEqual(req.preview, { kind: 'command', command: 'rm -rf build', note: null, reason: null });
  const rest = collect(s.id, (e) => e.type === 'turn_end');
  await api(`/api/sessions/${s.id}/answer`, { method: 'POST', body: { id: req.id, choice: 'no', feedback: 'only delete build/tmp' } });
  const events = await rest;
  const result = events.find((e) => e.type === 'tool_result');
  assert.equal(result.isError, true);
  assert.match(result.content ?? JSON.stringify(result), /only delete build\/tmp/);
});

test('a plan request is answered over HTTP and switches the mode', async () => {
  script = [call('p1', 'exit_plan_mode', { plan: '# Add hello\n- create hello.txt' }), { content: 'planned' }];
  const s = await newSession({ mode: 'plan' });
  const stream = collect(s.id, (e) => e.type === 'plan_request');
  await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'plan it' } });
  const req = (await stream).at(-1);
  assert.equal(req.planMarkdown, '# Add hello\n- create hello.txt');
  assert.deepEqual(req.options.map((o) => o.id), ['auto', 'manual', 'keep']);
  const rest = collect(s.id, (e) => e.type === 'turn_end');
  await api(`/api/sessions/${s.id}/answer`, { method: 'POST', body: { id: req.id, choice: 'manual' } });
  const events = await rest;
  assert.ok(events.some((e) => e.type === 'mode' && e.mode === 'manual'));
  assert.equal((await json(`/api/sessions/${s.id}`)).body.mode, 'manual');
});

test('interrupt aborts the turn, and a pending question is closed as "no"', async () => {
  let release;
  hold = new Promise((r) => { release = r; });
  const s = await newSession();
  try {
    const stream = collect(s.id, (e) => e.type === 'turn_end');
    await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'long one' } });
    await new Promise((r) => setTimeout(r, 150));
    const r = await json(`/api/sessions/${s.id}/interrupt`, { method: 'POST', body: {} });
    assert.equal(r.body.stopped, true);
    const events = await stream;
    assert.equal(events.at(-1).type, 'turn_end');
    assert.equal(events.at(-1).stats.interrupted, true);
  } finally { hold = null; release(); }

  script = [call('w2', 'write_file', { path: 'never.txt', content: 'x' })];
  const s2 = await newSession({ mode: 'manual' });
  const ask = collect(s2.id, (e) => e.type === 'permission_request');
  await api(`/api/sessions/${s2.id}/prompt`, { method: 'POST', body: { text: 'write' } });
  const req = (await ask).at(-1);
  const end = collect(s2.id, (e) => e.type === 'turn_end');
  await api(`/api/sessions/${s2.id}/interrupt`, { method: 'POST', body: {} });
  const events = await end;
  assert.ok(events.some((e) => e.type === 'request_closed' && e.id === req.id && e.choice === 'no'));
  assert.ok(!fs.existsSync(path.join(project, 'never.txt')));
  assert.equal((await json(`/api/sessions/${s2.id}`)).body.running, false);
});

test('onActivity tells a host what runs and waits, and stopTurn stops a reply', async () => {
  const reports = [];
  let wake = () => {};
  const s = await startServer({ cwd: project, settings, onActivity: (list) => { reports.push(list); wake(); } });
  const call2 = (p, body) => fetch(`http://127.0.0.1:${s.port}${p}`, { method: 'POST', headers: { [TOKEN_HEADER]: s.token, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  /** The first report (new ones only) where the session matches. */
  const report = async (id, ok) => {
    const end = Date.now() + 10_000;
    for (;;) {
      while (reports.length) { const row = reports.shift().find((x) => x.id === id); if (row && ok(row)) return row; }
      if (Date.now() > end) throw new Error('no matching activity report');
      await new Promise((r) => { wake = r; setTimeout(r, 200); });
    }
  };
  let release = () => {};
  try {
    const { id } = await call2('/api/sessions', { mode: 'manual' });
    script = [call('c1', 'run_command', { command: 'echo hi' }), { content: 'ok' }];
    await call2(`/api/sessions/${id}/prompt`, { text: 'run it' });
    const waiting = await report(id, (r) => r.waiting);
    assert.equal(waiting.waiting, 'approval');
    assert.equal(waiting.title, 'run it');
    assert.equal(waiting.cwd, project);
    assert.equal(waiting.running, true);
    const { pending } = await (await fetch(`http://127.0.0.1:${s.port}/api/sessions/${id}`, { headers: { [TOKEN_HEADER]: s.token } })).json();
    await call2(`/api/sessions/${id}/answer`, { id: pending[0].id, choice: 'yes' });
    const done = await report(id, (r) => !r.running);
    assert.deepEqual([done.waiting, done.outcome], [null, 'done']);

    hold = new Promise((r) => { release = r; });
    await call2(`/api/sessions/${id}/prompt`, { text: 'again' });
    await report(id, (r) => r.running);
    assert.equal(s.stopTurn('nope'), false);
    assert.equal(s.stopTurn(id), true);
    assert.equal((await report(id, (r) => !r.running)).outcome, 'stopped');
    assert.equal(s.stopTurn(id), false);
  } finally { release(); hold = null; script = []; await s.close(); }
});

test('a host can keep the keys itself, switch self-updates off and add to the system prompt', async () => {
  const kept = {};
  const keyStore = { load: () => kept, save: async (name, key) => { kept[name] = key; }, remove: async (name) => { const had = name in kept; delete kept[name]; return had ? [name] : []; } };
  const s = await startServer({ cwd: project, settings, updates: false, keyStore, appendSystemPrompt: 'HOST-NOTE-42', listOwnFolder: false });
  const call2 = (p, method = 'GET', body) => fetch(`http://127.0.0.1:${s.port}${p}`, { method, headers: { [TOKEN_HEADER]: s.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const had = process.env.TEST_API_KEY;
  delete process.env.TEST_API_KEY;
  try {
    assert.equal((await call2('/api/update', 'POST', {})).status, 403);
    assert.equal((await (await call2('/api/update')).json()).available, null);

    assert.equal((await call2('/api/providers/keyed/key', 'PUT', { key: GOOD_KEY })).status, 200);
    assert.equal(kept.TEST_API_KEY, GOOD_KEY);
    assert.ok(!fs.existsSync(CREDENTIALS_FILE) || !fs.readFileSync(CREDENTIALS_FILE, 'utf8').includes(GOOD_KEY));
    const row = (await (await call2('/api/providers')).json()).providers.find((p) => p.id === 'keyed');
    assert.deepEqual([row.saved, row.fromEnvironment], [true, false]);
    assert.equal((await call2('/api/providers/keyed/key', 'DELETE')).status, 200);
    assert.deepEqual([kept.TEST_API_KEY, process.env.TEST_API_KEY], [undefined, undefined]);

    const { id } = await (await call2('/api/sessions', 'POST', {})).json();
    script = [{ content: 'ok' }];
    const ended = collect(id, (e) => e.type === 'turn_end', { token: s.token, port: s.port });
    await call2(`/api/sessions/${id}/prompt`, 'POST', { text: 'hi' });
    await ended;
    assert.match(JSON.stringify(lastChat.messages[0]), /HOST-NOTE-42/);
  } finally { if (had !== undefined) process.env.TEST_API_KEY = had; script = []; await s.close(); }
});

test('mode and model can be changed; bad values are refused', async () => {
  const s = await newSession();
  assert.equal((await json(`/api/sessions/${s.id}/mode`, { method: 'POST', body: { mode: 'plan' } })).body.mode, 'plan');
  assert.equal((await api(`/api/sessions/${s.id}/mode`, { method: 'POST', body: { mode: 'chaos' } })).status, 400);
  assert.equal((await json(`/api/sessions/${s.id}/model`, { method: 'POST', body: { model: 'test:m' } })).body.model, 'test:m');
  let release;
  hold = new Promise((r) => { release = r; });
  try {
    await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'a' } });
    assert.equal((await api(`/api/sessions/${s.id}/model`, { method: 'POST', body: { model: 'test:m' } })).status, 409);
  } finally {
    hold = null; release();
    await api(`/api/sessions/${s.id}/interrupt`, { method: 'POST', body: { force: true } });
  }
  assert.equal((await api('/api/sessions/does-not-exist')).status, 404);
});

test('files and commands for @ and / suggestions', async () => {
  fs.writeFileSync(path.join(project, 'readme.md'), '# hi');
  const f = (await json('/api/files?q=rea')).body.files;
  assert.ok(f.some((x) => x.name === 'readme.md'));
  assert.deepEqual((await json('/api/files?q=../')).body.files, []);
  const cmds = (await json('/api/commands')).body.commands;
  assert.ok(cmds.some((x) => x.name === 'init'));
});

// ── API keys ───────────────────────────────────────────────────────────────
test('providers report keys only masked; a refused key is not saved; a good key is saved and masked', async () => {
  const list = async () => (await json('/api/providers')).body.providers;
  const keyed = (await list()).find((p) => p.id === 'keyed');
  assert.equal(keyed.hasKey, false);
  assert.ok(!(await list()).some((p) => 'apiKey' in p || 'keyEnv' in p));

  const bad = await api('/api/providers/keyed/key', { method: 'PUT', body: { key: 'sk-test-wrong-key-000000' } });
  assert.equal(bad.status, 400);
  const badText = await bad.text();
  assert.match(badText, /refused that key/);
  assert.doesNotMatch(badText, /sk-test-wrong-key/);
  assert.ok(!fs.existsSync(CREDENTIALS_FILE) || !fs.readFileSync(CREDENTIALS_FILE, 'utf8').includes('wrong'));

  const good = await api('/api/providers/keyed/key', { method: 'PUT', body: { key: GOOD_KEY } });
  assert.equal(good.status, 200);
  const goodText = await good.text();
  assert.doesNotMatch(goodText, new RegExp(GOOD_KEY));
  assert.equal(JSON.parse(goodText).maskedKey, 'sk-tes…7890');
  assert.equal(JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8')).keys.TEST_API_KEY, GOOD_KEY);

  const after = (await list()).find((p) => p.id === 'keyed');
  assert.equal(after.hasKey, true);
  assert.equal(after.saved, true);
  assert.equal(after.maskedKey, 'sk-tes…7890');

  // No response anywhere contains the key.
  const s = await newSession({ model: 'keyed:m' });
  for (const p of ['/api/providers', '/api/sessions', `/api/sessions/${s.id}`, '/api/commands']) {
    assert.doesNotMatch(await (await api(p)).text(), new RegExp(GOOD_KEY), p);
  }

  const del = await json('/api/providers/keyed/key', { method: 'DELETE' });
  assert.equal(del.body.removed, true);
  assert.equal(del.body.hasKey, false);
  assert.equal((await list()).find((p) => p.id === 'keyed').hasKey, false);
  assert.equal((await api('/api/providers/nosuch/key', { method: 'PUT', body: { key: 'x' } })).status, 404);
});

test('a prompt without a key says how to add one', async () => {
  const s = await newSession({ model: 'keyed:m' });
  const r = await json(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'hi' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /no API key/);
});

test('events carry a time; tool results carry display data with no terminal colours', async () => {
  fs.writeFileSync(path.join(project, 'edit-me.txt'), 'one\ntwo\n');
  script = [call('e1', 'edit_file', { path: 'edit-me.txt', old_text: 'two', new_text: 'TWO\nthree' }), { content: 'edited' }];
  const s = await newSession({ mode: 'auto' });
  const done = collect(s.id, (e) => e.type === 'turn_end');
  await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'edit' } });
  const events = await done;
  assert.ok(events.every((e) => typeof e.at === 'number' && e.at > 0));
  const r = events.find((e) => e.type === 'tool_result' && e.name === 'edit_file');
  assert.deepEqual(r.display, { kind: 'edit', path: 'edit-me.txt', added: 2, removed: 1, hunks: [{ startLine: 2, old: 'two', new: 'TWO\nthree' }] });
  assert.doesNotMatch(r.summary, /\x1b\[/);
});

test('the session summary has the folder, the git branch and a title', async () => {
  const { gitBranch } = await import('../src/server.js');
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'sub'));
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/rate-limit\n');
  assert.equal(gitBranch(path.join(repo, 'sub')), 'feature/rate-limit');
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), '0123456789abcdef\n');
  assert.equal(gitBranch(repo), '0123456');
  const s = await newSession();
  assert.equal(s.folder, 'project');
  assert.equal(s.title, null);
});

// ── Phase 4: projects, resume, models, settings, attachments ───────────────
test('a session can open in another folder; bad folders are refused; projects are listed', async () => {
  const other = path.join(tmp, 'other-project');
  fs.mkdirSync(other, { recursive: true });
  const s = await newSession({ cwd: other });
  assert.equal(s.cwd, other);
  assert.equal((await api('/api/sessions', { method: 'POST', body: { cwd: path.join(tmp, 'nope') } })).status, 400);
  fs.writeFileSync(path.join(tmp, 'a-file'), 'x');
  assert.equal((await api('/api/sessions', { method: 'POST', body: { cwd: path.join(tmp, 'a-file') } })).status, 400);
  const projects = (await json('/api/projects')).body.projects;
  assert.equal(projects[0].cwd, project); // the folder h-chat web started in comes first
  const listed = (await json(`/api/sessions?cwd=${encodeURIComponent(other)}`)).body;
  assert.equal(listed.cwd, other);
  assert.ok(listed.open.some((x) => x.id === s.id));
});

test('resuming a saved session replays it as events', async () => {
  const todos = [{ content: 'Read', status: 'completed' }];
  script = [call('t1', 'todo_write', { todos }), { content: 'All done here.' }];
  const s = await newSession();
  await Promise.all([collect(s.id, (e) => e.type === 'turn_end'), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'remember me' } })]);
  await api(`/api/sessions/${s.id}/close`, { method: 'POST', body: {} });
  const saved = (await json('/api/sessions')).body.saved;
  assert.ok(saved.some((x) => x.id === s.id && x.title === 'remember me'));
  const again = (await json('/api/sessions', { method: 'POST', body: { resume: s.id } })).body;
  assert.equal(again.id, s.id);
  assert.equal(again.title, 'remember me');
  const events = await collect(s.id, (e) => e.type === 'turn_end');
  assert.deepEqual(events.map((e) => e.type), ['turn_start', 'tool_use', 'tool_result', 'text_delta', 'reply_end', 'turn_end']);
  assert.equal(events[0].text, 'remember me'); // no system notes
  assert.deepEqual(events[2].display, { kind: 'todos', todos });
});

test('sessions can be renamed and deleted, open or saved; IDs cannot escape the folder', async () => {
  script = [{ content: 'Hi.' }];
  const s = await newSession();
  await Promise.all([collect(s.id, (e) => e.type === 'turn_end'), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'first words' } })]);
  // Open: the summary, an event and the saved file all take the new name.
  const seen = collect(s.id, (e) => e.type === 'title');
  assert.equal((await json(`/api/sessions/${s.id}/rename`, { method: 'POST', body: { title: '  Login   limits ' } })).body.title, 'Login limits');
  assert.equal((await seen).at(-1).title, 'Login limits');
  assert.equal((await json(`/api/sessions/${s.id}`)).body.title, 'Login limits');
  assert.equal((await json(`/api/sessions/${s.id}/rename`, { method: 'POST', body: { title: '   ' } })).status, 400);
  await api(`/api/sessions/${s.id}/close`, { method: 'POST', body: {} });
  let saved = (await json('/api/sessions')).body.saved;
  assert.equal(saved.find((x) => x.id === s.id).title, 'Login limits');
  // Saved: rename the file; a resumed session keeps the name, and a later save does not reset it.
  assert.equal((await json(`/api/sessions/${s.id}/rename`, { method: 'POST', body: { title: 'Rate limits' } })).status, 200);
  const again = (await json('/api/sessions', { method: 'POST', body: { resume: s.id } })).body;
  assert.equal(again.title, 'Rate limits');
  script = [{ content: 'Again.' }];
  await Promise.all([collect(s.id, (e, all) => all.filter((x) => x.type === 'turn_end').length === 2), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'more' } })]);
  saved = (await json('/api/sessions')).body.saved;
  assert.equal(saved.find((x) => x.id === s.id).title, 'Rate limits');
  // Delete closes the open session and removes the file.
  assert.equal((await json(`/api/sessions/${s.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await json(`/api/sessions/${s.id}`)).status, 404);
  assert.ok(!(await json('/api/sessions')).body.saved.some((x) => x.id === s.id));
  assert.equal((await json(`/api/sessions/${s.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await json(`/api/sessions/..%2F..%2Fsecret`, { method: 'DELETE' })).status, 400);
  assert.equal((await json(`/api/sessions/..%2Fx/rename`, { method: 'POST', body: { title: 'x' } })).status, 404);
});

test('a running session cannot be deleted', async () => {
  let release;
  hold = new Promise((r) => { release = r; });
  const s = await newSession();
  const started = collect(s.id, (e) => e.type === 'turn_start');
  await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'wait' } });
  await started;
  assert.equal((await json(`/api/sessions/${s.id}`, { method: 'DELETE' })).status, 409);
  await api(`/api/sessions/${s.id}/interrupt`, { method: 'POST', body: { force: true } });
  hold = null; release();
});

test('effort and thinking settings', async () => {
  const s = await newSession();
  let r = await json(`/api/sessions/${s.id}/settings`, { method: 'POST', body: { thinking: false } });
  assert.equal(r.body.thinking, false);
  r = await json(`/api/sessions/${s.id}/settings`, { method: 'POST', body: { effort: 'high' } });
  assert.equal(r.status, 400); // an openai-compatible model without an effort setting
  r = await json(`/api/sessions/${s.id}/settings`, { method: 'POST', body: { effort: null } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.effortLevels, []);
});

test('models are grouped by provider', async () => {
  const s = await newSession();
  const m = (await json(`/api/models?session=${s.id}`)).body;
  assert.equal(m.current, 'test:m');
  assert.deepEqual(m.groups.find((g) => g.id === 'test').models[0], { spec: 'test:m', id: 'm', provider: 'test', context: 1_000_000, vision: true, tools: true });
  assert.ok(!m.groups.some((g) => g.id === 'keyed')); // no key, so not offered
});

test('files list line counts for @', async () => {
  fs.writeFileSync(path.join(project, 'three.txt'), 'a\nb\nc\n');
  const f = (await json('/api/files?q=three')).body.files;
  assert.deepEqual(f.find((x) => x.name === 'three.txt'), { name: 'three.txt', dir: false, lines: 3 });
});

test('a prompt can carry a pasted image and a dropped file', async () => {
  script = [{ content: 'seen' }];
  try {
    const s = await newSession();
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex').toString('base64');
    const done = collect(s.id, (e) => e.type === 'turn_end');
    const r = await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'what is this', images: [{ name: 'shot.png', mime: 'image/png', data: png }], files: [{ name: 'notes.md', text: '# notes' }] } });
    assert.equal(r.status, 202);
    const events = await done;
    assert.deepEqual(events[0].notes, ['Attached image shot.png', 'Attached notes.md']);
    const user = lastChat.messages.filter((x) => x.role === 'user').at(-1);
    const parts = Array.isArray(user.content) ? user.content : [];
    assert.ok(parts.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,')));
    assert.match(JSON.stringify(user.content), /<file path=\\"notes.md\\" source=\\"dropped by the user\\">/);
    const bad = await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'x', images: [{ name: 'a.svg', mime: 'image/svg+xml', data: 'PHN2Zy8+' }] } });
    assert.equal(bad.status, 400);
  } finally { /* nothing to undo */ }
});

// ── Phase 5: usage, compact, rewind, side questions, settings ──────────────
test('the summary carries context and usage numbers', async () => {
  script = [{ content: 'hello' }];
  const s = await newSession();
  await Promise.all([collect(s.id, (e) => e.type === 'turn_end'), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'hi' } })]);
  const u = (await json(`/api/sessions/${s.id}`)).body.usage;
  assert.equal(u.requests, 1);
  assert.ok(u.contextTokens > 0);
  assert.equal(u.contextWindowKnown, false); // the fake model has no pinned window
  assert.equal(u.compactAt, 0.8);
});

test('rewind puts files back, reports outside changes, and can force', async () => {
  fs.writeFileSync(path.join(project, 'rw.txt'), 'original\n');
  script = [call('e1', 'edit_file', { path: 'rw.txt', old_text: 'original', new_text: 'changed by agent' }), { content: 'done' }];
  const s = await newSession({ mode: 'auto' });
  await Promise.all([collect(s.id, (e) => e.type === 'turn_end'), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'change rw' } })]);
  const turns = (await json(`/api/sessions/${s.id}/turns`)).body.turns;
  assert.equal(turns.length, 1);
  assert.deepEqual({ files: turns[0].files, added: turns[0].added, removed: turns[0].removed, conflicts: turns[0].conflicts }, { files: ['rw.txt'], added: 1, removed: 1, conflicts: [] });
  assert.equal(turns[0].label, 'change rw');

  fs.writeFileSync(path.join(project, 'rw.txt'), 'changed by agent\nand by hand\n');
  assert.deepEqual((await json(`/api/sessions/${s.id}/turns`)).body.turns[0].conflicts, ['rw.txt']);
  const refused = await json(`/api/sessions/${s.id}/rewind`, { method: 'POST', body: { turn: turns[0].id } });
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body.conflicts, ['rw.txt']);
  const ev = collect(s.id, (e) => e.type === 'rewound');
  const ok = await json(`/api/sessions/${s.id}/rewind`, { method: 'POST', body: { turn: turns[0].id, force: true } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.files, ['rw.txt']);
  assert.equal(fs.readFileSync(path.join(project, 'rw.txt'), 'utf8'), 'original\n');
  assert.equal((await ev).at(-1).label, 'change rw');
  assert.deepEqual((await json(`/api/sessions/${s.id}/turns`)).body.turns, []);
});

test('editing a message rewinds the conversation to it and puts its files back', async () => {
  fs.writeFileSync(path.join(project, 'ed.txt'), 'original\n');
  script = [
    call('e1', 'edit_file', { path: 'ed.txt', old_text: 'original', new_text: 'first change' }), { content: 'done' },
    call('e2', 'edit_file', { path: 'ed.txt', old_text: 'first change', new_text: 'second change' }), { content: 'done again' },
  ];
  const s = await newSession({ mode: 'auto' });
  await Promise.all([collect(s.id, (e) => e.type === 'turn_end'), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'first edit' } })]);
  // The stream replays from the start: wait for the second turn's own turn_end.
  await Promise.all([collect(s.id, (e, all) => all.filter((x) => x.type === 'turn_end').length === 2), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'second edit' } })]);
  assert.equal(fs.readFileSync(path.join(project, 'ed.txt'), 'utf8'), 'second change\n');

  // A file changed by hand since: the edit is refused, like a rewind over a conflict.
  fs.writeFileSync(path.join(project, 'ed.txt'), 'outside change\n');
  const refused = await json(`/api/sessions/${s.id}/edit`, { method: 'POST', body: { index: 0, text: 'first edit' } });
  assert.equal(refused.status, 409);

  fs.writeFileSync(path.join(project, 'ed.txt'), 'second change\n');
  const ev = collect(s.id, (e) => e.type === 'edited');
  const ok = await json(`/api/sessions/${s.id}/edit`, { method: 'POST', body: { index: 0, text: 'first edit' } });
  assert.equal(ok.status, 200);
  const events = await ev;
  assert.equal(events.at(-1).userIndex, 0);
  assert.equal(events.at(-1).turns, 2);
  assert.deepEqual(events.at(-1).files, ['ed.txt']);
  assert.equal(fs.readFileSync(path.join(project, 'ed.txt'), 'utf8'), 'original\n');

  // The conversation rewound to before the edited message: the next prompt is the first user message again.
  script = [{ content: 'ok' }];
  await Promise.all([collect(s.id, (e, all) => all.filter((x) => x.type === 'turn_end').length === 3), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'first edit (corrected)' } })]);
  assert.equal(lastChat.messages.filter((m) => m.role === 'user').length, 1);

  // A message that is no longer in the conversation is refused.
  const bad = await json(`/api/sessions/${s.id}/edit`, { method: 'POST', body: { index: 3, text: 'x' } });
  assert.equal(bad.status, 404);
  const empty = await json(`/api/sessions/${s.id}/edit`, { method: 'POST', body: { index: 0, text: '  ' } });
  assert.equal(empty.status, 400);
});

test('a side question streams as btw events and is not added to the conversation', async () => {
  script = [{ content: 'It means fifteen minutes' }];
  const s = await newSession();
  const ev = collect(s.id, (e) => e.type === 'btw_end');
  assert.equal((await api(`/api/sessions/${s.id}/btw`, { method: 'POST', body: { question: 'what is windowMs?' } })).status, 202);
  const events = await ev;
  assert.equal(events.find((e) => e.type === 'btw_start').question, 'what is windowMs?');
  assert.equal(events.filter((e) => e.type === 'btw_delta').map((e) => e.text).join(''), 'It means fifteen minutes');
  assert.ok(!events.at(-1).error);
  assert.match(JSON.stringify(lastChat.messages.at(-1)), /<btw>what is windowMs\?<\/btw>/);
  const again = (await json(`/api/sessions/${s.id}`)).body;
  assert.equal(again.title, null); // nothing was added
});

test('compact now needs a conversation and refuses while busy', async () => {
  const s = await newSession();
  assert.equal((await api(`/api/sessions/${s.id}/compact`, { method: 'POST', body: {} })).status, 400);
});

test('settings are read from and saved to the user settings file', async () => {
  const before = (await json('/api/settings')).body;
  assert.equal(before.mode, 'auto');
  const r = await json('/api/settings', { method: 'PUT', body: { fallbackModel: 'test:m', mode: 'manual', autoThinking: false } });
  assert.equal(r.status, 200);
  assert.deepEqual({ f: r.body.fallbackModel, m: r.body.mode, a: r.body.autoThinking }, { f: 'test:m', m: 'manual', a: false });
  const { USER_SETTINGS } = await import('../src/config.js');
  const saved = JSON.parse(fs.readFileSync(USER_SETTINGS, 'utf8'));
  assert.equal(saved.permissions.mode, 'manual');
  assert.equal((await api('/api/settings', { method: 'PUT', body: { mode: 'ultracode' } })).status, 400); // never the default
  await api('/api/settings', { method: 'PUT', body: { fallbackModel: null, mode: 'auto', autoThinking: true } });
  assert.equal(JSON.parse(fs.readFileSync(USER_SETTINGS, 'utf8')).fallbackModel, undefined);
});

test('lineDelta counts added and removed lines', async () => {
  const { lineDelta } = await import('../src/server.js');
  assert.deepEqual(lineDelta('a\nb\nc', 'a\nB\nc\nd'), { added: 2, removed: 1 });
  assert.deepEqual(lineDelta('', 'x\ny'), { added: 2, removed: 0 });
});

// ── Cavalry and Infantry ───────────────────────────────────────────────────
test('an Infantry scout streams tagged events, is listed in the summary, and replays after resume', async () => {
  // Main sends a scout; the scout answers; main finishes. The fake model serves replies in order.
  script = [call('inf1', 'send_infantry', { description: 'find the port', prompt: 'Which port?' }), { content: 'Port 8080.' }, { content: 'It listens on 8080.' }];
  const s = await newSession();
  const [events] = await Promise.all([collect(s.id, (e) => e.type === 'turn_end'), api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'which port' } })]);
  const start = events.find((e) => e.type === 'agent_start');
  assert.equal(start.rank, 'infantry');
  assert.equal(start.callId, 'inf1');
  assert.equal(start.access, 'read');
  assert.ok(events.some((e) => e.type === 'text_delta' && e.agent?.id === start.id && e.text.includes('8080')));
  const end = events.find((e) => e.type === 'agent_end');
  assert.equal(end.state, 'done');
  assert.equal(end.report, 'Port 8080.');
  assert.ok(events.indexOf(end) < events.findIndex((e) => e.type === 'tool_result' && e.id === 'inf1'));

  const summary = (await json(`/api/sessions/${s.id}`)).body;
  assert.equal(summary.agents.length, 1);
  assert.equal(summary.agents[0].state, 'done');
  assert.ok(!('messages' in summary.agents[0]));
  assert.equal((await api(`/api/sessions/${s.id}/agents/${start.id}/stop`, { method: 'POST', body: {} })).status, 404);

  await api(`/api/sessions/${s.id}/close`, { method: 'POST', body: {} });
  await json('/api/sessions', { method: 'POST', body: { resume: s.id } });
  const replay = await collect(s.id, (e) => e.type === 'turn_end');
  const types = replay.map((e) => (e.agent ? `${e.type}@agent` : e.type));
  assert.deepEqual(types, ['turn_start', 'tool_use', 'agent_start@agent', 'text_delta@agent', 'reply_end@agent', 'agent_end@agent', 'tool_result', 'text_delta', 'reply_end', 'turn_end']);
  assert.equal((await json(`/api/sessions/${s.id}`)).body.agents[0].state, 'done');
});

test('agent types are listed with the folders custom ones load from', async () => {
  const dir = path.join(project, '.hierieschat', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'tester.md'), '---\nname: tester\nrank: infantry\naccess: write\ndescription: Writes tests.\n---\nWrite tests.\n');
  const r = (await json('/api/agent-types')).body;
  const names = r.types.map((t) => t.name);
  assert.ok(['cavalry', 'infantry', 'infantry-scout', 'tester'].every((n) => names.includes(n)));
  assert.deepEqual(r.types.find((t) => t.name === 'tester'), { name: 'tester', rank: 'infantry', access: 'write', description: 'Writes tests.', scope: 'project', model: null, tools: null, file: r.types.find((t) => t.name === 'tester').file });
  assert.equal(r.limits.maxInfantry, 3);
  fs.rmSync(path.join(project, '.hierieschat'), { recursive: true });
});

// ── Uploads (attach any file) ───────────────────────────────────────────────
const uploadRaw = (name, data, headers = {}) => fetch(`${base}/api/uploads`, {
  method: 'POST',
  headers: { [TOKEN_HEADER]: srv.token, 'content-type': 'application/octet-stream', ...(name == null ? {} : { 'x-file-name': encodeURIComponent(name) }), ...headers },
  body: data,
});

test('uploads: a 50 MB binary streams to disk; requests without the octet-stream type or a name are refused', async () => {
  const big = Buffer.alloc(50 * 1024 * 1024, 7);
  const r = await uploadRaw('model weights.bin', big);
  assert.equal(r.status, 201);
  const up = await r.json();
  assert.equal(up.size, big.length);
  assert.equal(up.kind, 'binary');
  assert.equal(up.name, 'model weights.bin');
  assert.equal((await uploadRaw('x.txt', 'hi', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await uploadRaw(null, 'hi')).status, 400);
  assert.equal((await uploadRaw('../../etc/passwd', 'root')).status, 201); // the name is reduced to its last part
  const noToken = await fetch(`${base}/api/uploads`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'a' }, body: 'x' });
  assert.equal(noToken.status, 401);
  assert.equal((await api(`/api/uploads/${up.id}`, { method: 'DELETE' })).status, 200);
});

test('uploads: a message carries their content; deleting the session deletes the files', async () => {
  const { makeXlsx, makePdf } = await import('./fixtures/office.js');
  const xls = await (await uploadRaw('prices.xlsx', makeXlsx({ Prices: [['Item', 'Price'], ['Tea', 3]] }))).json();
  const pdf = await (await uploadRaw('notes.pdf', makePdf(['Meeting on Friday']))).json();
  const png = await (await uploadRaw('shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))).json();
  assert.deepEqual([xls.kind, pdf.kind, png.kind], ['xlsx', 'pdf', 'image']);
  assert.match(pdf.info, /^1 page/);
  script = [{ content: 'Got them.' }];
  const s = await newSession();
  const [events] = await Promise.all([
    collect(s.id, (e) => e.type === 'turn_end'),
    api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'read these', uploads: [xls.id, pdf.id, png.id] } }),
  ]);
  assert.equal((await json(`/api/sessions/${s.id}`)).body.title, 'read these'); // no attachment markup in the title
  const start = events.find((e) => e.type === 'turn_start');
  assert.deepEqual(start.notes.slice(0, 3), [`Attached prices.xlsx (${xls.info})`, `Attached notes.pdf (${pdf.info})`, 'Attached image shot.png']);
  const user = lastChat.messages.find((m) => m.role === 'user');
  const text = Array.isArray(user.content) ? user.content.map((p) => p.text ?? '').join('') : user.content;
  assert.match(text, /<attachment name="prices\.xlsx" kind="xlsx"[^>]*>\n## Sheet: Prices[\s\S]*Tea\t3/);
  assert.match(text, /<attachment name="notes\.pdf" kind="pdf"[^>]*>\n--- Page 1 ---\nMeeting on Friday/);
  assert.ok(Array.isArray(user.content) && user.content.some((p) => p.type === 'image_url'), 'the picture goes as an image');
  // A used or unknown upload id is refused rather than silently dropped.
  assert.equal((await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'again', uploads: ['nope'] } })).status, 400);
  // Resumed later, the user message shows the attachment notes, not the extracted text.
  await api(`/api/sessions/${s.id}/close`, { method: 'POST', body: {} });
  await json('/api/sessions', { method: 'POST', body: { resume: s.id } });
  const replay = await collect(s.id, (e) => e.type === 'turn_end');
  const replayStart = replay.find((e) => e.type === 'turn_start');
  assert.equal(replayStart.text, 'read these');
  assert.deepEqual(replayStart.notes, [`Attached prices.xlsx (${xls.info})`, `Attached notes.pdf (${pdf.info})`]);
  // Deleting the conversation removes its uploaded files.
  const dirs = () => fs.readdirSync(path.join(tmp, 'home', 'uploads'));
  assert.ok(dirs().includes(xls.id) && dirs().includes(png.id));
  assert.equal((await api(`/api/sessions/${s.id}`, { method: 'DELETE' })).status, 200);
  assert.ok(!dirs().includes(xls.id) && !dirs().includes(pdf.id) && !dirs().includes(png.id));
});

const QS = [
  { question: 'Which library?', header: 'Library', multiSelect: false, options: [{ label: 'A', description: 'first' }, { label: 'B' }] },
  { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] },
];

test('ask_user: question_request is answered over /answer with { answers }', async () => {
  script = [call('q1', 'ask_user', { questions: QS }), { content: 'thanks' }];
  const s = await newSession();
  const stream = collect(s.id, (e) => e.type === 'question_request');
  await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'go' } });
  const req = (await stream).at(-1);
  assert.equal(req.questions.length, 2);
  const url = `/api/sessions/${s.id}/answer`;
  assert.equal((await api(url, { method: 'POST', body: { id: req.id, answers: [{ selected: ['A'], other: null }] } })).status, 400);
  assert.equal((await api(url, { method: 'POST', body: { id: req.id, answers: [{ selected: ['Z'], other: null }, { selected: [], other: 'hi' }] } })).status, 400);
  // a reconnecting page gets the pending request back
  const replay = await collect(s.id, (e) => e.type === 'question_request');
  assert.ok(replay.some((e) => e.id === req.id));
  const rest = collect(s.id, (e) => e.type === 'turn_end');
  const ok = await api(url, { method: 'POST', body: { id: req.id, answers: [{ selected: ['A'], other: null }, { selected: ['X'], other: 'custom' }] } });
  assert.equal(ok.status, 200);
  const events = await rest;
  const result = events.find((e) => e.type === 'tool_result');
  assert.match(result.content ?? JSON.stringify(result), /The user answered/);
  assert.match(JSON.stringify(result), /Which extras\?\\" = \\"X, custom/);
  assert.ok(events.some((e) => e.type === 'request_closed' && e.id === req.id));
});

test('ask_user: { cancelled: true } dismisses the questions', async () => {
  script = [call('q2', 'ask_user', { questions: QS }), { content: 'ok' }];
  const s = await newSession();
  const stream = collect(s.id, (e) => e.type === 'question_request');
  await api(`/api/sessions/${s.id}/prompt`, { method: 'POST', body: { text: 'go' } });
  const req = (await stream).at(-1);
  const rest = collect(s.id, (e) => e.type === 'turn_end');
  assert.equal((await api(`/api/sessions/${s.id}/answer`, { method: 'POST', body: { id: req.id, cancelled: true } })).status, 200);
  assert.match(JSON.stringify(await rest), /dismissed/);
});

// ── Updates ────────────────────────────────────────────────────────────────
const { fakeRepo } = await import('./helpers-update.js');

test('GET /api/update reports the running version; POST needs the token and the Host/Origin checks', async () => {
  const s = (await json('/api/update?check=0')).body;
  assert.equal(typeof s.running, 'string');
  assert.equal(s.restartPending, false);
  assert.equal(s.restartable, false);
  assert.equal((await api('/api/update', { method: 'POST', token: null })).status, 401);
  assert.equal((await api('/api/update', { method: 'POST', headers: { origin: 'http://evil.example' } })).status, 403);
});

test('POST /api/update updates, reports from/to and asks the supervisor to restart', async () => {
  const r = fakeRepo('1.0.0');
  r.publish('1.1.0');
  let restarted = 0;
  const s = await startServer({ cwd: project, settings, installDir: r.install, onRestart: () => { restarted++; } });
  try {
    const get = (p, o = {}) => fetch(`http://127.0.0.1:${s.port}${p}`, { ...o, headers: { [TOKEN_HEADER]: s.token } }).then((x) => x.json());
    assert.equal((await get('/api/update?check=0')).running, '1.0.0');
    const res = await get('/api/update', { method: 'POST' });
    assert.equal(res.ok, true);
    assert.equal(res.from, '1.0.0');
    assert.equal(res.to, '1.1.0');
    assert.equal(res.restartPending, true);
    assert.equal(res.restartable, true);
    const after = await get('/api/update?check=0');
    assert.equal(after.running, '1.0.0'); // this process still runs the old code until the restart
    assert.equal(after.version, '1.1.0');
    await new Promise((x) => setTimeout(x, 900));
    assert.equal(restarted, 1);
    // Nothing new: no second restart.
    const again = await get('/api/update', { method: 'POST' });
    assert.equal(again.changed, false);
  } finally { await s.close(); }
});

test('POST /api/update reports a dirty checkout as an error with a hint', async () => {
  const r = fakeRepo('1.0.0');
  r.publish('1.1.0');
  fs.writeFileSync(path.join(r.install, 'package.json'), '{"name":"fake-hchat","version":"1.0.0","x":1}');
  const s = await startServer({ cwd: project, settings, installDir: r.install, onRestart: () => assert.fail('must not restart') });
  try {
    const res = await fetch(`http://127.0.0.1:${s.port}/api/update`, { method: 'POST', headers: { [TOKEN_HEADER]: s.token } }).then((x) => x.json());
    assert.equal(res.ok, false);
    assert.equal(res.code, 'dirty');
    assert.ok(res.hint);
    assert.equal(res.restartPending, false);
  } finally { await s.close(); }
});

test('the restart waits until no reply is running (drain)', async () => {
  const r = fakeRepo('1.0.0');
  r.publish('1.1.0');
  let restarted = 0;
  const s = await startServer({ cwd: project, settings, installDir: r.install, onRestart: () => { restarted++; } });
  const get = (p, o = {}) => fetch(`http://127.0.0.1:${s.port}${p}`, { ...o, headers: { [TOKEN_HEADER]: s.token, 'content-type': 'application/json' } });
  let release;
  hold = new Promise((x) => { release = x; });
  try {
    const sess = await (await get('/api/sessions', { method: 'POST', body: '{}' })).json();
    assert.equal((await get(`/api/sessions/${sess.id}/prompt`, { method: 'POST', body: JSON.stringify({ text: 'busy' }) })).status, 202);
    const res = await (await get('/api/update', { method: 'POST' })).json();
    assert.equal(res.ok, true);
    assert.equal(res.restartPending, true);
    assert.equal(res.turnsRunning, true);
    await new Promise((x) => setTimeout(x, 1800));
    assert.equal(restarted, 0, 'must not restart while a reply runs');
    hold = null; release();
    await get(`/api/sessions/${sess.id}/interrupt`, { method: 'POST', body: JSON.stringify({ force: true }) });
    for (let i = 0; i < 40 && !restarted; i++) await new Promise((x) => setTimeout(x, 100));
    assert.equal(restarted, 1);
  } finally { hold = null; release?.(); await s.close(); }
});

test('index.html is never cached, so a reload picks up a new build', async () => {
  const dist = fs.mkdtempSync(path.join(tmp, 'dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>x</title>');
  const s = await startServer({ cwd: project, settings, distDir: dist });
  try {
    const res = await fetch(`http://127.0.0.1:${s.port}/`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  } finally { await s.close(); }
});

test('commands, MCP servers and hooks: create, list, edit and delete from the Settings API', async () => {
  const home = process.env.HIERIES_CONFIG_DIR;
  // Commands
  let r = await json('/api/commands', { method: 'POST', body: { name: 'git:ship', description: 'Ship it', body: 'Ship $ARGUMENTS', scope: 'project' } });
  assert.equal(r.status, 201);
  assert.ok(fs.existsSync(path.join(project, '.hierieschat', 'commands', 'git', 'ship.md')));
  assert.equal((await json('/api/commands', { method: 'POST', body: { name: 'git:ship', body: 'x', scope: 'project' } })).status, 409);
  assert.equal((await json('/api/commands', { method: 'POST', body: { name: '../evil', body: 'x' } })).status, 400);
  r = await json('/api/commands/git%3Aship');
  assert.equal(r.body.command.description, 'Ship it');
  assert.equal(r.body.command.scope, 'project');
  assert.equal((await json('/api/commands/git%3Aship', { method: 'PUT', body: { description: 'Ship v2', body: 'Go' } })).status, 200);
  assert.equal((await json('/api/commands/git%3Aship')).body.command.body.trim(), 'Go');
  assert.equal((await json('/api/commands/git%3Aship', { method: 'DELETE' })).status, 200);
  assert.equal(fs.existsSync(path.join(project, '.hierieschat', 'commands', 'git')), false, 'empty namespace folder is removed');
  assert.equal((await json('/api/commands/git%3Aship')).status, 404);

  // MCP servers: env values stay masked, and sending the mask back keeps the saved value
  r = await json('/api/mcp', { method: 'POST', body: { name: 'files', scope: 'user', command: 'npx', args: ['-y', 'srv'], env: { TOKEN: 'secret-1234' } } });
  assert.equal(r.status, 201);
  assert.equal((await json('/api/mcp', { method: 'POST', body: { name: 'bad-name', command: 'x' } })).status, 400);
  assert.equal((await json('/api/mcp', { method: 'POST', body: { name: 'files', command: 'npx' } })).status, 409);
  r = await json('/api/mcp');
  const files = r.body.servers.find((x) => x.name === 'files');
  assert.equal(files.env.TOKEN, '••••1234');
  assert.ok(!JSON.stringify(r.body).includes('secret-1234'));
  await json('/api/mcp/files', { method: 'PUT', body: { scope: 'user', command: 'node', args: [], env: { TOKEN: '••••1234', MORE: 'v' } } });
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'mcp.json'), 'utf8')).mcpServers.files;
  assert.deepEqual([saved.command, saved.env.TOKEN, saved.env.MORE], ['node', 'secret-1234', 'v']);
  assert.equal((await json('/api/mcp/files?scope=user', { method: 'DELETE' })).status, 200);
  assert.equal((await json('/api/mcp')).body.servers.length, 0);

  // Hooks
  r = await json('/api/hooks', { method: 'POST', body: { event: 'PostToolUse', matcher: 'write_file|edit_file', command: 'echo hi', scope: 'project' } });
  assert.equal(r.status, 201);
  assert.equal((await json('/api/hooks', { method: 'POST', body: { event: 'Nope', command: 'x' } })).status, 400);
  assert.equal((await json('/api/hooks', { method: 'POST', body: { event: 'Stop', command: 'x', matcher: '(' } })).status, 400);
  let list = (await json('/api/hooks')).body.hooks;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'project:PostToolUse:0');
  assert.equal((await json('/api/hooks/project%3APostToolUse%3A0', { method: 'PUT', body: { matcher: '', command: 'echo bye', timeout: 5 } })).status, 200);
  const s = JSON.parse(fs.readFileSync(path.join(project, '.hierieschat', 'settings.json'), 'utf8'));
  assert.deepEqual(s.hooks.PostToolUse, [{ command: 'echo bye', timeout: 5 }]);
  assert.equal((await json('/api/hooks/project%3APostToolUse%3A0', { method: 'DELETE' })).status, 200);
  assert.equal((await json('/api/hooks')).body.hooks.length, 0);
  assert.equal((await json('/api/hooks/claude%3AStop%3A0', { method: 'DELETE' })).status, 400);
});

test('the bundled filesystem MCP server is listed, runs in the project, and can be switched off', async () => {
  // A server that reads settings from disk, like the real one (the shared server has a fixed settings object).
  const own = await startServer({ cwd: project });
  const ownJson = async (p, { method = 'GET', body } = {}) => {
    const r = await fetch(`http://127.0.0.1:${own.port}${p}`, { method, headers: { [TOKEN_HEADER]: own.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const saved = process.env.HIERIES_BUNDLED_MCP;
  delete process.env.HIERIES_BUNDLED_MCP; // test/setup.js turns it off for the other tests
  try {
    let list = (await ownJson('/api/mcp')).body.servers;
    const fsrv = list.find((x) => x.name === 'filesystem');
    assert.deepEqual([fsrv.scope, fsrv.disabled], ['bundled', false]);
    const { loadMcpConfigs } = await import('../src/mcp.js');
    assert.equal(loadMcpConfigs(project, {}).get('filesystem').cwd, project, 'its "." folder is the project');
    assert.equal(loadMcpConfigs(project).has('filesystem'), false, 'only with settings are bundled servers included');
    assert.equal((await ownJson('/api/mcp/filesystem/enabled', { method: 'PUT', body: { enabled: false } })).status, 200);
    assert.equal((await ownJson('/api/mcp')).body.servers.find((x) => x.name === 'filesystem').disabled, true);
    assert.equal(loadMcpConfigs(project, { mcp: { disabled: ['filesystem'] } }).has('filesystem'), false);
    assert.equal((await ownJson('/api/mcp/nope/enabled', { method: 'PUT', body: { enabled: false } })).status, 404);
    // A server of the same name in the project replaces it.
    await ownJson('/api/mcp', { method: 'POST', body: { name: 'filesystem', scope: 'project', command: 'node', args: [] } });
    assert.equal((await ownJson('/api/mcp')).body.servers.find((x) => x.scope === 'bundled').overridden, true);
    assert.equal(loadMcpConfigs(project, {}).get('filesystem').command, 'node');
    await ownJson('/api/mcp/filesystem?scope=project', { method: 'DELETE' });
    await ownJson('/api/mcp/filesystem/enabled', { method: 'PUT', body: { enabled: true } });
  } finally { await own.close(); if (saved !== undefined) process.env.HIERIES_BUNDLED_MCP = saved; }
});
