// What the Microsoft Store version adds to the server: asking before anything goes to an online
// provider, finding local models, signing in with OpenRouter, and deleting the recorded data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-store-'));
process.env.HIERIES_CONFIG_DIR = path.join(tmp, 'home'); // must be set before the modules load
delete process.env.OPENROUTER_API_KEY;
const project = path.join(tmp, 'project');
fs.mkdirSync(project, { recursive: true });

const { startServer, TOKEN_HEADER } = await import('../src/server.js');
const { staysLocal } = await import('../src/online.js');
const { HOME } = await import('../src/config.js');

const NEW_KEY = 'sk-or-test-from-sign-in';
let chats = 0;
let exchanged = null;
const body = async (req) => { let s = ''; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; };
// One fake server plays Ollama, LM Studio, OpenRouter and the chat API.
const fake = http.createServer(async (req, res) => {
  const b = await body(req);
  const json = (v, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
  if (req.url === '/api/tags') return json({ models: [{ name: 'chatty:1b' }, { name: 'coder:7b' }, { name: 'huge:120b-cloud' }] });
  if (req.url === '/api/show') return json({ capabilities: b.model === 'coder:7b' ? ['completion', 'tools'] : ['completion'], model_info: { 'x.context_length': 32768 } });
  if (req.url === '/v1/auth/keys') { exchanged = b; return b.code === 'good' ? json({ key: NEW_KEY }) : json({ error: 'bad code' }, 403); }
  if (req.url === '/v1/key') return json({}, req.headers.authorization === `Bearer ${NEW_KEY}` ? 200 : 401);
  if (req.url === '/v1/chat/completions') {
    chats++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  }
  return json({}, 404);
});

let srv, online = false;
const kept = {};
before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const root = `http://127.0.0.1:${fake.address().port}`;
  const settings = {
    model: 'far:m', autoThinking: false, thinking: false, selfReview: false,
    providers: {
      far: { type: 'openai-compatible', name: 'Far Away', baseUrl: `${root}/v1`, apiKey: 'k', defaultModel: 'm', models: ['m'] },
      ollama: { baseUrl: `${root}/v1`, models: ['coder:7b'] },
      lmstudio: { baseUrl: 'http://127.0.0.1:9/v1' }, // nothing answers there
      openrouter: { baseUrl: `${root}/v1` },
    },
  };
  srv = await startServer({
    cwd: project, settings, eraseData: () => {},
    consent: { get: () => online, set: async (v) => { online = v; } },
    keyStore: { load: () => ({ ...kept }), save: async (n, k) => { kept[n] = k; }, remove: async (n) => { const had = n in kept; delete kept[n]; return had ? [n] : []; } },
  });
});
after(async () => { await srv?.close(); fake.close(); fake.closeAllConnections(); });

const call = async (p, method = 'GET', data) => {
  const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method, headers: { [TOKEN_HEADER]: srv.token, ...(data ? { 'content-type': 'application/json' } : {}) }, body: data && JSON.stringify(data) });
  return { status: r.status, body: await r.json() };
};
const until = async (check, what) => { for (let i = 0; i < 100; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`Timed out waiting for ${what}`); };
const idle = (id) => until(async () => !(await call(`/api/sessions/${id}`)).body.running, 'the reply to end');

test('what counts as staying on this computer', () => {
  const ollama = { local: true, baseUrl: 'http://localhost:11434/v1' };
  assert.equal(staysLocal(ollama, 'llama3:8b'), true);
  assert.equal(staysLocal(ollama, 'gpt-oss:120b-cloud'), false);
  assert.equal(staysLocal({ local: true, baseUrl: 'http://10.0.0.5:11434/v1' }, 'llama3:8b'), false);
  assert.equal(staysLocal({ baseUrl: 'https://api.openai.com/v1' }, 'gpt'), false);
});

test('nothing goes to an online provider before the user agrees, or after they change their mind', async () => {
  const s = (await call('/api/sessions', 'POST', {})).body;
  assert.equal(s.needsConsent, true);
  for (const [route, data] of [['prompt', { text: 'hi' }], ['btw', { question: 'hi' }], ['edit', { index: 0, text: 'hi' }]]) {
    const r = await call(`/api/sessions/${s.id}/${route}`, 'POST', data);
    assert.equal(r.status, 403, route);
    assert.match(r.body.error, /Agree to send your messages to Far Away/);
  }
  assert.equal(chats, 0);

  // A model on this computer needs no agreement, and its failures never fall back to one that does.
  assert.equal((await call(`/api/sessions/${s.id}/model`, 'POST', { model: 'ollama:coder:7b' })).body.needsConsent, false);
  assert.equal((await call(`/api/sessions/${s.id}/prompt`, 'POST', { text: 'hi' })).status, 202);
  await idle(s.id);
  assert.equal(chats, 1);

  await call(`/api/sessions/${s.id}/model`, 'POST', { model: 'far:m' });
  assert.equal((await call('/api/consent', 'PUT', { online: 'yes' })).status, 400);
  assert.deepEqual((await call('/api/consent', 'PUT', { online: true })).body, { online: true });
  assert.equal((await call(`/api/sessions/${s.id}`)).body.needsConsent, false);
  assert.equal((await call(`/api/sessions/${s.id}/prompt`, 'POST', { text: 'hi' })).status, 202);
  await idle(s.id);
  assert.equal(chats, 2);

  await call('/api/consent', 'PUT', { online: false });
  assert.equal((await call(`/api/sessions/${s.id}/prompt`, 'POST', { text: 'hi' })).status, 403);
});

test('the gate sits under every request, not only the routes', async () => {
  const { streamChat } = await import('../src/api.js');
  const before = chats;
  await assert.rejects(streamChat({ provider: { id: 'far', name: 'Far Away', baseUrl: `http://127.0.0.1:${fake.address().port}/v1` }, keys: ['k'], model: 'm', messages: [{ role: 'user', content: 'hi' }] }), { code: 'NO_CONSENT' });
  assert.equal(chats, before);
});

test('local models: the ones that can call tools come first, cloud ones are left out', async () => {
  const { apps } = (await call('/api/local-models')).body;
  assert.deepEqual(apps.map((a) => [a.id, a.name, a.running]), [['ollama', 'Ollama', true], ['lmstudio', 'LM Studio', false]]);
  assert.deepEqual(apps[0].models, [
    { id: 'coder:7b', tools: true, context: 32768, spec: 'ollama:coder:7b' },
    { id: 'chatty:1b', tools: false, context: 32768, spec: 'ollama:chatty:1b' },
  ]);
});

test('signing in with OpenRouter brings back a key the page never sees', async () => {
  const start = async () => new URL((await call('/api/openrouter-sign-in', 'POST', {})).body.url);
  const state = async () => (await call('/api/openrouter-sign-in')).body;
  let url = await start();
  assert.equal(url.pathname, '/auth');
  const back = new URL(url.searchParams.get('callback_url'));
  assert.equal(back.hostname, 'localhost');
  assert.equal((await state()).state, 'waiting');
  const at = (q) => fetch(`http://127.0.0.1:${back.port}/callback${q}`);
  assert.equal((await at('')).status, 400);
  assert.equal((await at('?code=good')).status, 200);
  await until(async () => (await state()).state === 'done', 'the key to be saved');
  assert.equal(kept.OPENROUTER_API_KEY, NEW_KEY);
  const challenge = crypto.createHash('sha256').update(exchanged.code_verifier).digest('base64url');
  assert.equal(challenge, url.searchParams.get('code_challenge'));
  assert.ok(!JSON.stringify(await state()).includes(NEW_KEY));
  await assert.rejects(at('?code=good'), 'the page on this computer is gone');

  url = await start();
  assert.equal((await fetch(`http://127.0.0.1:${new URL(url.searchParams.get('callback_url')).port}/callback?code=bad`)).status, 502);
  await until(async () => (await state()).state === 'failed', 'the refusal');
  assert.match((await state()).error, /403/);
});

test('deleting the data removes conversations and keys, and keeps what the user wrote', async () => {
  assert.ok(HOME.startsWith(tmp), 'never the real folder');
  const write = (rel) => { const f = path.join(HOME, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f; };
  const gone = ['uploads/a/file.txt', 'images/p.png', 'plans/p.md'].map(write);
  const stays = ['skills/mine/SKILL.md', 'commands/go.md', 'settings.json'].map(write);
  assert.ok(fs.readdirSync(path.join(HOME, 'sessions')).length);
  online = true;
  const r = await call('/api/data', 'DELETE');
  assert.deepEqual([r.status, r.body], [200, { ok: true, left: [] }]);
  for (const f of gone) assert.ok(!fs.existsSync(f), f);
  for (const f of stays) assert.ok(fs.existsSync(f), f);
  assert.ok(!fs.existsSync(path.join(HOME, 'sessions')));
  assert.deepEqual([kept, process.env.OPENROUTER_API_KEY, online], [{}, undefined, false]);
});

test('a host that offers none of this has none of it', async () => {
  const plain = await startServer({ cwd: project, settings: {} });
  try {
    for (const [p, method] of [['/api/data', 'DELETE'], ['/api/consent', 'GET']]) {
      assert.equal((await fetch(`http://127.0.0.1:${plain.port}${p}`, { method, headers: { [TOKEN_HEADER]: plain.token } })).status, 404);
    }
  } finally { await plain.close(); }
});
