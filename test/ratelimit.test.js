// The shared request queue (src/ratelimit.js): requests stay under a provider's rpm limit even
// when many start at once, lower priorities leave room for the main session, and the count is
// shared between processes.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CONFIG = fs.mkdtempSync(path.join(os.tmpdir(), 'hieries-rate-'));
process.env.HIERIES_CONFIG_DIR = CONFIG;
const rl = await import('../src/ratelimit.js');
const { streamChat } = await import('../src/api.js');
const here = path.dirname(fileURLToPath(import.meta.url));

const WINDOW = 1000;
rl._setWindowMs(WINDOW);

/** Most hits that fall within any one window. */
function maxInWindow(times, windowMs = WINDOW) {
  const t = [...times].sort((a, b) => a - b);
  let best = 0;
  for (let i = 0, j = 0; j < t.length; j++) {
    while (t[j] - t[i] >= windowMs) i++;
    best = Math.max(best, j - i + 1);
  }
  return best;
}

function fakeOpenAI() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    hits.push(Date.now());
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  return new Promise((r) => srv.listen(0, () => r({ srv, hits, url: `http://127.0.0.1:${srv.address().port}/v1` })));
}

function fakeAnthropic() {
  const hits = [];
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const srv = http.createServer((req, res) => {
    hits.push(Date.now());
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } }) +
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }) +
      ev('content_block_stop', { index: 0 }) +
      ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }) +
      ev('message_stop', {}),
    );
  });
  return new Promise((r) => srv.listen(0, () => r({ srv, hits, url: `http://127.0.0.1:${srv.address().port}/v1` })));
}

test('20 requests started at once stay under rpm 5 in every window', async () => {
  rl._reset();
  const { srv, hits, url } = await fakeOpenAI();
  const provider = { id: 'fake', type: 'openai-compatible', name: 'Fake', baseUrl: url, apiKey: 'key-burst', rpm: 5 };
  const results = await Promise.all(Array.from({ length: 20 }, () =>
    streamChat({ provider, keys: ['key-burst'], model: 'm', messages: [{ role: 'user', content: 'hi' }] })));
  srv.close();
  assert.equal(results.length, 20);
  assert.equal(hits.length, 20);
  assert.ok(maxInWindow(hits) <= 5, `at most 5 per window, got ${maxInWindow(hits)}`);
});

test('Claude requests go through the queue too', async () => {
  rl._reset();
  const { srv, hits, url } = await fakeAnthropic();
  const provider = { id: 'anthropic', type: 'anthropic', name: 'Anthropic', baseUrl: url, apiKey: 'key-claude', rpm: 2 };
  // Load the SDK first, so its one-time start-up delay doesn't bunch up the timed requests.
  await streamChat({ provider: { ...provider, rpm: undefined, apiKey: 'warm' }, keys: ['warm'], model: 'claude-test', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
  hits.length = 0;
  const replies = await Promise.all(Array.from({ length: 5 }, () =>
    streamChat({ provider, keys: ['key-claude'], model: 'claude-test', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 })));
  srv.close();
  assert.ok(replies.every((r) => r.content === 'ok'));
  assert.equal(hits.length, 5);
  assert.ok(maxInWindow(hits) <= 2, `at most 2 per window, got ${maxInWindow(hits)}`);
});

test('Infantry and Cavalry leave the last slots of the minute for the main session', async () => {
  rl._reset();
  const provider = { id: 'p', rpm: 10, apiKey: 'key-reserve' };
  assert.equal(rl.allowedFor(10, 0), 10);
  assert.equal(rl.allowedFor(10, 1), 8);
  assert.equal(rl.allowedFor(10, 2), 6);
  const ac = new AbortController();
  let infantryGranted = 0;
  const infantry = Array.from({ length: 10 }, () => rl.acquire(provider, 'key-reserve', { priority: 2, signal: ac.signal }).then(() => { infantryGranted++; }, () => {}));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(infantryGranted, 6);
  // The main session still gets its turn straight away.
  const t0 = Date.now();
  await rl.acquire(provider, 'key-reserve', { priority: 0 });
  assert.ok(Date.now() - t0 < 100);
  const state = rl.queueState(provider, 'key-reserve');
  assert.equal(state.used, 7);
  assert.equal(state.byWho.infantry, 6);
  assert.equal(state.byWho.main, 1);
  assert.equal(state.waiting.length, 4);
  ac.abort();
  await Promise.all(infantry);
  assert.equal(rl.queueState(provider, 'key-reserve').waiting.length, 0);
});

test('a waiting main-session request goes before Infantry that queued earlier', async () => {
  rl._reset();
  const provider = { id: 'p', rpm: 2, apiKey: 'key-order', reserveForMain: 0 };
  await rl.acquire(provider, 'key-order');
  await rl.acquire(provider, 'key-order');
  const order = [];
  const a = rl.acquire(provider, 'key-order', { priority: 2 }).then(() => order.push('infantry'));
  const b = rl.acquire(provider, 'key-order', { priority: 0 }).then(() => order.push('main'));
  await Promise.all([a, b]);
  assert.deepEqual(order, ['main', 'infantry']);
});

test('a slot is counted from when the request arrived, not from when it was granted', async () => {
  rl._reset();
  const provider = { id: 'p', rpm: 1, apiKey: 'key-arrival' };
  const arrived = await rl.acquire(provider, 'key-arrival');
  await new Promise((r) => setTimeout(r, 400)); // a cold connection
  const arrivedAt = Date.now();
  arrived();
  await rl.acquire(provider, 'key-arrival');
  const gap = Date.now() - arrivedAt;
  assert.ok(gap >= WINDOW, `the next request could only go a full window after the arrival, went after ${gap} ms`);
  assert.ok(gap < WINDOW + 1000, `reporting the arrival frees the slot on time, took ${gap} ms`);
});

test('a slot whose request is never reported still frees, a little later', async () => {
  rl._reset();
  const provider = { id: 'p', rpm: 1, apiKey: 'key-silent' };
  const t0 = Date.now();
  await rl.acquire(provider, 'key-silent');
  await rl.acquire(provider, 'key-silent');
  const gap = Date.now() - t0;
  assert.ok(gap >= WINDOW + 2000 && gap < WINDOW + 4000, `took ${gap} ms`);
});

test('two processes share one limit through the ledger file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hieries-rate-x-'));
  const child = path.join(here, 'fixtures', 'rate-child.mjs');
  const runOne = () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [child], { env: { ...process.env, HIERIES_CONFIG_DIR: dir, RATE_N: '6', RATE_RPM: '4', RATE_WINDOW: '1500' }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`child exited ${code}`))));
  });
  const [a, b] = await Promise.all([runOne(), runOne()]);
  const all = [...a, ...b];
  assert.equal(all.length, 12);
  assert.ok(maxInWindow(all, 1500) <= 4, `at most 4 per window across both processes, got ${maxInWindow(all, 1500)}`);
});
