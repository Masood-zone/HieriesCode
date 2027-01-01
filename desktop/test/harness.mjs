// Runs the real app for the tests: its own data folders, and a local stand-in for the model provider,
// so nothing leaves the computer and the user's own sessions are never touched.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron } from 'playwright-core';

const root = path.join(import.meta.dirname, '..');
/** HIERIES_TEST_APP: test a packaged app instead of the source: the path of its program, outside the repo. */
const packed = process.env.HIERIES_TEST_APP;
const electronPath = packed || createRequire(import.meta.url)('electron');

/** A fake OpenAI-compatible provider. Each request takes the next scripted reply. */
export async function startModel() {
  const model = { script: [], hold: null, requests: [], auth: [], url: '', routes: {} }; // routes: { '/path': (body) => JSON answer }
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      const route = model.routes[req.url];
      if (route) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(route(body ? JSON.parse(body) : {}))); return; }
      if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'm' }] })); return; }
      model.requests.push(JSON.parse(body));
      model.auth.push(req.headers.authorization);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': wait\n\n');
      if (model.hold) await model.hold;
      const delta = model.script.shift() ?? { content: 'done' };
      res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  model.url = `http://127.0.0.1:${server.address().port}`;
  model.close = () => { server.closeAllConnections(); server.close(); };
  return model;
}

export const toolCall = (id, name, args) => ({ tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] });

/** Separate folders for one test: the app's own data, the agent's, and a project. */
export function folders({ modelUrl, settings = {} } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hc-desktop-'))); // a Mac's temp folder is a link
  const f = { dir, data: path.join(dir, 'data'), home: path.join(dir, 'home'), project: path.join(dir, 'project') };
  for (const d of [f.data, f.home, f.project]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(f.project, 'notes.txt'), 'one\ntwo\n');
  if (modelUrl) {
    fs.writeFileSync(path.join(f.home, 'settings.json'), JSON.stringify({
      model: 'test:m', autoThinking: false, thinking: false, selfReview: false, permissions: { mode: 'manual' },
      providers: { test: { type: 'openai-compatible', name: 'Test', baseUrl: modelUrl, apiKey: 'k', defaultModel: 'm', models: ['m'] } },
      ...settings,
    }));
  }
  return f;
}

/** Start the app. state: what desktop.json holds from an earlier run. */
export async function launch(f, { state, env = {} } = {}) {
  if (state) fs.writeFileSync(path.join(f.data, 'desktop.json'), JSON.stringify({ online: true, ...state }));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/(_API_KEY|^ELECTRON_RUN_AS_NODE|^NODE_TEST_CONTEXT)$/.test(k)));
  const app = await _electron.launch({
    executablePath: electronPath, args: [...(packed ? [] : [root]), `--user-data-dir=${f.data}`],
    env: { ...clean, HIERIES_CONFIG_DIR: f.home, HIERIES_BUNDLED_MCP: '0', ...env },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  page.setDefaultTimeout(8000);
  const dismiss = page.getByRole('dialog', { name: /what.s new/i }).getByRole('button', { name: /close|got it/i }).first();
  await dismiss.click({ timeout: 1500 }).catch(() => {}); // the changelog opens once in a fresh profile
  return { app, page };
}

/** Quit without the "a reply is running" question, and wait until it is gone. */
export async function quit(app) {
  const proc = app.process();
  const gone = new Promise((r) => { if (proc.exitCode !== null) r(); else proc.once('exit', r); });
  await app.evaluate(({ app: a }) => { a.exit(0); }).catch(() => {});
  await gone;
}

export const readState = (f) => JSON.parse(fs.readFileSync(path.join(f.data, 'desktop.json'), 'utf8'));
export const visible = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? null);
export async function until(check, what, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
