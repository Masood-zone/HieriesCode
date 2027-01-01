// The bundled Fire language in the real app: the agent runs a program, and Settings can switch it off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { folders, launch, quit, startModel, toolCall, until } from './harness.mjs';

const exe = path.join(import.meta.dirname, '..', 'vendor', 'fire', 'fire.exe');

test('the agent can run Fire, without file access; npx servers start switched off', { skip: process.platform !== 'win32' ? 'Fire is for Windows only' : !fs.existsSync(exe) && 'run "pnpm fire" first' }, async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const f = folders({ modelUrl: model.url });
  const { app, page } = await launch(f, { state: { lastFolder: f.project }, env: { HIERIES_BUNDLED_MCP: '1' } });
  try {
    model.script = [
      toolCall('c1', 'mcp__fire__fire_run', { code: 'fn main() { print("${1234567 * 89}") }' }),
      toolCall('c2', 'mcp__fire__fire_run', { code: 'fn main() needs { Fs } { print("${Fs.read_text("C:/Windows/win.ini")}") }' }),
      { content: 'Calculated' },
    ];
    await page.locator('#prompt').fill('work it out');
    await page.locator('#prompt').press('Enter');
    await page.getByText('Calculated').waitFor({ timeout: 20_000 });
    const results = model.requests.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.content);
    assert.match(results[0], /109876463/);
    assert.doesNotMatch(results[1], /\[fonts\]|for 16-bit/i, 'no file contents');
    const offered = model.requests[0].tools.map((x) => x.function.name).filter((n) => n.startsWith('mcp__'));
    assert.ok(offered.length && offered.every((n) => n.startsWith('mcp__fire__')), offered.join());

    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('button', { name: 'MCP servers' }).click();
    assert.equal(await page.getByRole('switch', { name: 'context7 server' }).getAttribute('aria-checked'), 'false');
    await page.getByRole('switch', { name: 'fire server' }).click();
    await until(async () => (await page.getByRole('switch', { name: 'fire server' }).getAttribute('aria-checked')) === 'false', 'Fire to be off');
  } finally { await quit(app); }
});
