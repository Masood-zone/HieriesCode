// API keys in the desktop app: encrypted on disk, used by the engine, never shown to what the agent runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { folders, launch, quit, startModel, toolCall, until } from './harness.mjs';

const KEY = 'sk-test-desktop-key-1234567890';
const everything = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

test('a key is stored encrypted, survives a restart, stays out of commands, and can be removed', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const f = folders({
    modelUrl: model.url,
    settings: { model: 'keyed:m', permissions: { mode: 'ultracode' }, providers: { keyed: { type: 'openai-compatible', name: 'Keyed', baseUrl: model.url, keyEnv: 'KEYED_API_KEY', defaultModel: 'm', models: ['m'] } } },
  });
  const state = { lastFolder: f.project };
  let { app, page } = await launch(f, { state });
  const toSettings = async () => { await page.getByRole('button', { name: 'Settings' }).first().click(); await page.getByRole('button', { name: 'Models & providers' }).click(); };
  const row = () => page.getByRole('listitem').filter({ has: page.getByText('Keyed', { exact: true }) });
  try {
    await toSettings();
    await row().getByRole('button', { name: 'Add key' }).click();
    await page.getByPlaceholder('Paste your Keyed API key').fill(KEY);
    await page.getByRole('button', { name: 'Check and save' }).click();
    await row().getByText('Connected', { exact: true }).waitFor();
    assert.ok(fs.existsSync(path.join(f.data, 'keys.bin')));
    assert.ok(!fs.existsSync(path.join(f.home, 'config.json')));
    for (const dir of [f.data, f.home]) for (const file of everything(dir)) {
      let text = ''; try { text = fs.readFileSync(file, 'latin1'); } catch { continue; } // in use by Chromium
      assert.ok(!text.includes(KEY), `${file} holds the key`);
    }
    await quit(app);

    ({ app, page } = await launch(f));
    model.script = [toolCall('c1', 'run_command', { command: `echo "key=[${process.platform === 'win32' ? '$env:' : '$'}KEYED_API_KEY]"` }), { content: 'Checked' }];
    await page.locator('#prompt').fill('show the key');
    await page.locator('#prompt').press('Enter');
    await page.getByText('Checked').waitFor({ timeout: 20_000 });
    assert.equal(model.auth.at(-1), `Bearer ${KEY}`, 'the provider gets the key');
    const sent = JSON.stringify(model.requests.at(-1).messages);
    assert.match(sent, /key=\[\]/, 'a command does not');
    assert.ok(!sent.includes(KEY));

    await toSettings();
    await row().getByRole('button', { name: 'Remove' }).click();
    await row().getByText('Not connected').waitFor();
    await until(() => !fs.existsSync(path.join(f.data, 'keys.bin')), 'the key file to go');
  } finally { await quit(app); }
});

test('Linux without a keyring: the key is refused, not stored with a password anyone can look up', { skip: process.platform !== 'linux' && 'Linux only' }, async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const f = folders({
    modelUrl: model.url,
    settings: { providers: { test: { type: 'openai-compatible', name: 'Test', baseUrl: model.url, apiKey: 'k', defaultModel: 'm', models: ['m'] }, keyed: { type: 'openai-compatible', name: 'Keyed', baseUrl: model.url, keyEnv: 'KEYED_API_KEY', defaultModel: 'm', models: ['m'] } } },
  });
  const { app, page } = await launch(f, { state: { lastFolder: f.project }, env: { XDG_CURRENT_DESKTOP: 'none' } });
  try {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('button', { name: 'Models & providers' }).click();
    await page.getByRole('listitem').filter({ has: page.getByText('Keyed', { exact: true }) }).getByRole('button', { name: 'Add key' }).click();
    await page.getByPlaceholder('Paste your Keyed API key').fill(KEY);
    await page.getByRole('button', { name: 'Check and save' }).click();
    await page.getByText(/No system keyring was found/).first().waitFor();
    assert.ok(!fs.existsSync(path.join(f.data, 'keys.bin')));
  } finally { await quit(app); }
});
