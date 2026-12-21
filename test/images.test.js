// Pasted images: scaled down before sending, only the recent ones sent as pictures, and described
// by a vision model when the main model can't take them (or fails a request that has them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-img-'));
process.env.HIERIES_CONFIG_DIR = path.join(tmp, 'home'); // must be set before the modules load
process.env.NO_COLOR = '1';
const project = path.join(tmp, 'project');
fs.mkdirSync(project);

const sharp = (await import('sharp')).default;
const { shrinkImage, MAX_SIDE, MAX_IMAGES_SENT } = await import('../src/images.js');
const { sanitize } = await import('../src/api.js');
const { contentWithImages, fileAttachment } = await import('../src/attachments.js');
const { prepareDroppedFiles, inspectFile } = await import('../src/files.js');
const { runTurn } = await import('../src/agent.js');

/** A noisy photo-like JPEG (noise keeps it from compressing to nothing). */
async function photo(file, width, height) {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919) % 251;
  await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toFile(file);
  return file;
}
const smallPng = async (file) => { await sharp({ create: { width: 40, height: 30, channels: 3, background: '#3366cc' } }).png().toFile(file); return file; };

test('a big image is scaled down and re-encoded; a small one is sent as it is', async () => {
  const big = { path: await photo(path.join(project, 'big.jpg'), 3000, 2000), mime: 'image/jpeg' };
  await shrinkImage(big);
  assert.ok(big.sendPath && fs.existsSync(big.sendPath));
  const meta = await sharp(big.sendPath).metadata();
  assert.equal(Math.max(meta.width, meta.height), MAX_SIDE);
  assert.ok(fs.statSync(big.sendPath).size < fs.statSync(big.path).size);
  assert.equal(big.sendMime, 'image/jpeg');
  const url = contentWithImages('look', [big])[1].image_url.url;
  assert.match(url, /^data:image\/jpeg;base64,/);
  assert.equal(url.length, 'data:image/jpeg;base64,'.length + Math.ceil(fs.statSync(big.sendPath).size / 3) * 4);

  const small = { path: await smallPng(path.join(project, 'small.png')), mime: 'image/png' };
  await shrinkImage(small);
  assert.equal(small.sendPath, null);
  // Not an image at all: left alone, never throws.
  fs.writeFileSync(path.join(project, 'fake.png'), 'not a png');
  const fake = { path: path.join(project, 'fake.png') };
  await shrinkImage(fake);
  assert.equal(fake.sendPath, undefined);
});

test(`only the last ${MAX_IMAGES_SENT} images go as pictures; earlier ones are named`, async () => {
  const file = await smallPng(path.join(project, 'p.png'));
  const img = () => ({ path: file, mime: 'image/png', sendPath: null });
  const messages = [
    { role: 'user', content: 'old', images: [img(), img(), img(), img()] },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'new', images: Array.from({ length: 6 }, img) },
  ];
  const out = sanitize(messages, { vision: true });
  const pictures = (m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url').length : 0);
  assert.equal(pictures(out[0]) + pictures(out[2]), MAX_IMAGES_SENT);
  assert.equal(pictures(out[2]), 6);
  assert.match(out[0].content[0].text, /earlier image p\.png is not sent again/);
});

test('a model that cannot read images gets the description, or a note without one', () => {
  const imgs = [{ path: '/x/shot.png', description: 'A login form with a red "Invalid password" error.', describedBy: 'vis:vm' }, { path: '/x/other.png' }];
  const text = contentWithImages('what is wrong?', imgs, { vision: false });
  assert.equal(typeof text, 'string');
  assert.match(text, /Image shot\.png \(\/x\/shot\.png\), described by vis:vm:\n.*Invalid password/);
  assert.match(text, /image not shown: this model can't read images \(other\.png\)/);
});

test('videos are attached by path only, never as pictures', async () => {
  const file = path.join(project, 'clip.mp4');
  fs.writeFileSync(file, Buffer.alloc(2048, 1));
  const a = fileAttachment(file);
  assert.equal(a.kind, 'file');
  await prepareDroppedFiles([a]);
  assert.match(a.block, /<attachment name="clip\.mp4" kind="video"/);
  assert.match(a.block, /its content is not included/);
  // Web uploads go through inspectFile: a video is never an image (server.js sends only kind "image" as pictures).
  const rec = await inspectFile(file, 'clip.mov', { textDir: path.join(tmp, 'up') });
  assert.equal(rec.kind, 'video');
});

/** A fake OpenAI-compatible server for two models: the main one ("m") and a vision one ("vm"). */
async function fakeApi({ mainRefusesImages }) {
  const log = { main: [], vision: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"data":[]}'); } // model list
      const p = JSON.parse(body);
      const hasPicture = JSON.stringify(p.messages).includes('"image_url"');
      const sse = (delta) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      };
      if (p.model === 'vm') { log.vision.push(hasPicture); return sse({ content: 'DESCRIPTION: a dashboard with an empty chart' }); }
      log.main.push({ hasPicture, text: JSON.stringify(p.messages) });
      if (hasPicture && mainRefusesImages) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end('{"error":"Service Unavailable"}'); }
      sse({ content: 'answer' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, log, baseUrl };
}

function sessionFor(baseUrl, mainOptions = {}) {
  const main = { id: 'main', name: 'Main', baseUrl, apiKey: 'k', available: true, models: ['m'], modelOptions: { m: mainOptions } };
  const vis = { id: 'vis', name: 'Vis', baseUrl, apiKey: 'k', available: true, models: ['vm'] };
  return {
    cwd: project, provider: main, providers: { main, vis }, settings: { visionModel: 'vis:vm', autoVerify: false, selfReview: false },
    model: 'm', maxTokens: 1000, todos: [], readRoots: [],
    permissions: { mode: 'auto', allow: new Set(), deny: new Set(), always: new Set() },
    messages: [{ role: 'system', content: 'sys' }],
  };
}

test('a model marked text-only gets a description; each image is described once', async () => {
  const { server, log, baseUrl } = await fakeApi({ mainRefusesImages: false });
  const session = sessionFor(baseUrl, { vision: false });
  const image = await smallPng(path.join(project, 'dash.png'));
  try {
    const events = [];
    await runTurn(session, { text: 'why is the chart empty?', images: [{ path: image, mime: 'image/png' }] }, { emit: (e) => events.push(e) });
    await runTurn(session, 'and now?', { emit: () => {} });
    assert.equal(log.vision.length, 1);
    assert.equal(log.vision[0], true);
    assert.ok(log.main.every((r) => !r.hasPicture));
    assert.ok(log.main.every((r) => r.text.includes('DESCRIPTION: a dashboard')));
    assert.ok(events.some((e) => e.type === 'notice' && /Describing an image with vis:vm/.test(e.text)));
  } finally { server.close(); }
});

test('a request that fails with images is retried quickly as text, and the model is remembered', async () => {
  const { server, log, baseUrl } = await fakeApi({ mainRefusesImages: true });
  const session = sessionFor(baseUrl);
  const image = await photo(path.join(project, 'shot.jpg'), 2400, 1600);
  try {
    const events = [];
    const t0 = Date.now();
    const stats = await runTurn(session, { text: 'what is on screen?', images: [{ path: image, mime: 'image/jpeg' }] }, { emit: (e) => events.push(e) });
    assert.equal(stats.result, 'answer');
    // At most one retry of the image request (not the 7 a busy model gets), then text.
    const withPicture = log.main.filter((r) => r.hasPicture).length;
    assert.ok(withPicture >= 1 && withPicture <= 2, `image requests: ${withPicture}`);
    assert.ok(Date.now() - t0 < 15_000);
    assert.ok(!log.main.at(-1).hasPicture && log.main.at(-1).text.includes('DESCRIPTION'));
    assert.ok(events.some((e) => e.type === 'notice' && /HTTP 503\)\. Sending it as a text description/.test(e.text)));
    // The picture that was sent was the scaled-down copy.
    assert.ok(session.messages.find((m) => m.images)?.images[0].sendPath);

    // Next turn: the model is known not to take images, so no picture is tried again.
    const before = log.main.length;
    await runTurn(session, 'thanks', { emit: () => {} });
    assert.ok(log.main.slice(before).every((r) => !r.hasPicture));
    assert.equal(log.vision.length, 1);
  } finally { server.close(); }
});

test('a vision model still gets the picture; with no vision model a text-only one gets the note', async () => {
  const { server, log, baseUrl } = await fakeApi({ mainRefusesImages: false });
  const image = await smallPng(path.join(project, 'ok.png'));
  try {
    await runTurn(sessionFor(baseUrl), { text: 'look', images: [{ path: image, mime: 'image/png' }] }, { emit: () => {} });
    assert.equal(log.main.at(-1).hasPicture, true);
    assert.equal(log.vision.length, 0);

    const s = sessionFor(baseUrl, { vision: false });
    s.settings.visionModel = '';
    s.providers = { main: s.provider };
    const stats = await runTurn(s, { text: 'look', images: [{ path: image, mime: 'image/png' }] }, { emit: () => {} });
    assert.equal(stats.result, 'answer');
    assert.match(log.main.at(-1).text, /image not shown: this model can't read images/);
  } finally { server.close(); }
});
