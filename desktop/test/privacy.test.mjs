// The app without a key, the question before anything goes online, reporting a reply, deleting the data.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { folders, launch, quit, readState, startModel, until } from './harness.mjs';

const send = async (page, text) => { await page.locator('#prompt').fill(text); await page.locator('#prompt').press('Enter'); };

describe('privacy', { concurrency: 2 }, () => {
  test('works with a model on this computer: no key, no account, no question about sending', async (t) => {
    const model = await startModel();
    t.after(() => model.close());
    model.routes['/api/tags'] = () => ({ models: [{ name: 'coder:7b' }] });
    model.routes['/api/show'] = () => ({ capabilities: ['completion', 'tools'], model_info: {} });
    const f = folders({ modelUrl: model.url, settings: { model: undefined, providers: { ollama: { baseUrl: `${model.url}/v1` } } } });
    let { app, page } = await launch(f, { state: { lastFolder: f.project, online: false } });
    try {
      await page.getByRole('heading', { name: 'Choose a model' }).waitFor();
      await page.getByRole('button', { name: /Not now/ }).click();
      assert.ok(await page.locator('#prompt').isDisabled());
      await page.getByRole('button', { name: 'Settings' }).first().click(); // everything else is open
      await page.getByRole('heading', { name: 'Settings' }).waitFor();
      await page.getByRole('button', { name: /Back to/ }).click();
      await page.getByRole('button', { name: 'Choose a model' }).click();
      await page.getByRole('button', { name: /coder:7b/ }).click();
      model.script = [{ content: 'Answered here' }];
      await send(page, 'hello');
      await page.getByText('Answered here').waitFor({ timeout: 20_000 });
      assert.equal(readState(f).online, false);
      await quit(app);
      ({ app, page } = await launch(f)); // it is the default from now on
      await until(async () => !(await page.locator('#prompt').isDisabled()), 'the message box');
      assert.equal(await page.getByRole('heading', { name: 'Choose a model' }).count(), 0);
    } finally { await quit(app); }
  });

  test('asks before the first online message; the answer can be taken back; replies can be reported; data can be deleted', async (t) => {
    const model = await startModel();
    t.after(() => model.close());
    const f = folders({ modelUrl: model.url });
    const { app, page } = await launch(f, { state: { lastFolder: f.project, online: false } });
    const general = async () => { await page.getByRole('button', { name: 'Settings' }).first().click(); await page.getByRole('button', { name: 'General' }).click(); };
    try {
      await page.getByRole('heading', { name: 'Send your messages to Test?' }).waitFor();
      assert.ok(await page.locator('#prompt').isDisabled());
      await page.getByRole('button', { name: 'Agree and continue' }).click();
      await until(async () => !(await page.locator('#prompt').isDisabled()), 'the message box');
      await until(() => readState(f).online === true, 'the answer to be saved'); // the page unlocks before the file is written
      model.script = [{ content: 'A private reply' }];
      await send(page, 'hello');
      await page.getByText('A private reply').waitFor({ timeout: 20_000 });

      await app.evaluate(({ shell }) => { globalThis.opened = []; shell.openExternal = async (u) => { globalThis.opened.push(u); }; });
      await page.getByRole('button', { name: 'Report' }).click();
      await page.getByLabel('Unsafe code or command').check();
      await page.getByRole('button', { name: /Continue on GitHub/ }).click();
      const [url] = await until(() => app.evaluate(() => (globalThis.opened.length ? globalThis.opened : null)), 'the browser');
      assert.match(url, /^https:\/\/github\.com\/Masood-zone\/HieriesCode\/issues\/new\?/);
      assert.match(decodeURIComponent(url.replaceAll('+', ' ')), /Unsafe code or command/);
      assert.doesNotMatch(url, /private/, 'the reply only goes along when asked');

      await general();
      await page.getByRole('switch', { name: 'Send messages to online providers' }).click();
      await until(() => readState(f).online === false, 'the answer to be taken back');
      await page.getByRole('button', { name: /Back to/ }).click();
      await page.getByRole('heading', { name: 'Send your messages to Test?' }).waitFor();

      await until(() => fs.existsSync(path.join(f.home, 'sessions')), 'the saved session');
      await general();
      await page.getByRole('button', { name: 'Delete…' }).click();
      await page.getByRole('button', { name: 'Delete everything' }).click();
      await page.getByRole('heading', { name: /folder/i }).waitFor(); // as on the first launch
      assert.ok(!fs.existsSync(path.join(f.home, 'sessions')));
      assert.ok(fs.existsSync(path.join(f.home, 'settings.json')));
      assert.equal(readState(f).lastFolder, undefined);
    } finally { await quit(app); }
  });
});
