// The window, the tray's background mode and the page's bridge, in the real app.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { folders, launch, quit, readState, startModel, toolCall, until, visible } from './harness.mjs';

const composer = (page) => page.locator('#prompt');
async function send(page, text) { await composer(page).fill(text); await composer(page).press('Enter'); }

describe('desktop shell', { concurrency: 2 }, () => {
  test('first launch asks for a folder, then opens it; the page has no Node access', async (t) => {
    const model = await startModel();
    t.after(() => model.close());
    const f = folders({ modelUrl: model.url });
    const { app, page } = await launch(f);
    try {
      await page.getByRole('heading', { name: 'Choose a project folder' }).waitFor();
      await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }); }, f.project);
      await page.getByRole('button', { name: /Open folder/ }).click();
      await page.getByRole('heading', { name: /What should we build in project/ }).waitFor();
      await until(() => readState(f).lastFolder === f.project, 'the folder to be remembered');

      const access = await page.evaluate(() => ({ req: typeof globalThis.require, proc: typeof globalThis.process, api: Object.keys(window.hieries).sort() }));
      assert.deepEqual([access.req, access.proc], ['undefined', 'undefined']);
      assert.ok(!access.api.some((k) => /ipc|invoke|send/i.test(k)), access.api.join());
      assert.ok(!page.url().includes('token'), 'the token is not in the address');

      // It can't go anywhere else, or open a window.
      const before = page.url();
      const opened = await app.evaluate(({ shell }) => { globalThis.opened = []; shell.openExternal = async (u) => { globalThis.opened.push(u); }; return true; });
      assert.ok(opened);
      await page.evaluate(() => { location.href = 'https://example.com/'; });
      await page.evaluate(() => { window.open('https://example.org/'); window.open('file:///C:/Windows/win.ini'); });
      await until(() => app.evaluate(() => globalThis.opened.length >= 2), 'links to go to the browser');
      assert.equal(page.url(), before);
      assert.deepEqual((await app.evaluate(() => globalThis.opened)).sort(), ['https://example.com/', 'https://example.org/']);
      await assert.rejects(page.evaluate(() => window.hieries.openInEditor('\\\\server\\share\\x.txt')), process.platform === 'win32' ? /Network paths/ : /full path/);
      await assert.rejects(page.evaluate(() => window.hieries.revealInFolder('notes.txt')), /full path/);

      // A link to an editor: one slash before the path, or the editor takes its first folder for a server.
      await app.evaluate(({ app: a }) => { globalThis.opened = []; a.getApplicationNameForProtocol = () => 'Editor'; });
      await page.evaluate((file) => window.hieries.openInEditor(file, 2), path.join(f.project, 'notes.txt'));
      assert.match((await app.evaluate(() => globalThis.opened))[0], /^vscode:\/\/file\/[^/].*\/project\/notes\.txt:2$/);
    } finally { await quit(app); }
  });

  test('closing the window keeps a reply running; an approval brings its session back', async (t) => {
    const model = await startModel();
    t.after(() => model.close());
    const f = folders({ modelUrl: model.url });
    const { app, page } = await launch(f, { state: { lastFolder: f.project } });
    try {
      await app.evaluate(({ Notification }) => { globalThis.notes = []; Notification.prototype.show = function () { globalThis.notes.push(this); }; });
      let release;
      model.hold = new Promise((r) => { release = r; });
      model.script = [toolCall('c1', 'write_file', { path: 'new.txt', content: 'hello\n' }), { content: 'All done here' }];
      await send(page, 'make a file');
      await until(() => model.requests.length > 0, 'the request');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      assert.equal(await visible(app), false, 'closed to the tray, still running');
      assert.equal(readState(f).trayExplained, true);
      release(); model.hold = null;

      // Mac and Linux also say where the window went this way; Windows has a balloon for that.
      const titles = process.platform === 'win32' ? ['HieriesCode needs your approval'] : ['HieriesCode is still running', 'HieriesCode needs your approval'];
      const shown = () => app.evaluate(() => globalThis.notes.map((n) => n.title));
      await until(async () => (await shown()).length >= titles.length, 'the approval notification').catch(async (e) => {
        const can = await app.evaluate(({ Notification }) => Notification.isSupported());
        throw new Error(`${e.message}. Shown: ${JSON.stringify(await shown())}. Notifications supported: ${can}`);
      });
      assert.deepEqual(await shown(), titles);
      assert.ok(!fs.existsSync(path.join(f.project, 'new.txt')), 'nothing is written before the approval');
      await app.evaluate(() => { globalThis.notes.at(-1).emit('click'); });
      await until(() => visible(app), 'the window to come back');
      await page.getByRole('button', { name: /^Allow once/ }).click();
      await page.getByText('All done here').waitFor();
      assert.equal(fs.readFileSync(path.join(f.project, 'new.txt'), 'utf8'), 'hello\n');
    } finally { model.hold = null; await quit(app); }
  });

  test('a second start shows the running window; with the tray setting off, closing quits', async (t) => {
    const model = await startModel();
    t.after(() => model.close());
    const f = folders({ modelUrl: model.url });
    const { app, page } = await launch(f, { state: { lastFolder: f.project, trayExplained: true } });
    const proc = app.process();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    assert.equal(await visible(app), false);
    await app.evaluate(({ app: a }) => { a.emit('second-instance'); });
    assert.equal(await visible(app), true);

    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('button', { name: 'General' }).click();
    const gone = new Promise((r) => proc.once('exit', r));
    await page.getByRole('switch', { name: /Keep running in the (tray|menu bar)/ }).click();
    await until(() => readState(f).prefs?.closeToTray === false, 'the setting to be saved');
    await app.evaluate(({ BrowserWindow }) => { setImmediate(() => BrowserWindow.getAllWindows()[0].close()); });
    await gone;
  });

  test('a crashed engine comes back with the same conversation and draft', async (t) => {
    const model = await startModel();
    t.after(() => model.close());
    const f = folders({ modelUrl: model.url });
    const { app, page } = await launch(f, { state: { lastFolder: f.project } });
    try {
      model.script = [{ content: 'The first answer' }];
      await send(page, 'remember this');
      await page.getByText('The first answer').waitFor();
      await composer(page).fill('half a thought');
      await until(() => page.evaluate(() => Object.values(localStorage).some((v) => v.includes('half a thought'))), 'the draft to be saved');
      const pid = await app.evaluate(({ app: a }) => a.getAppMetrics().find((m) => m.serviceName === 'HieriesCode engine' || m.name === 'HieriesCode engine')?.pid);
      assert.ok(pid, 'the engine process');
      // Watched from inside the page: on a fast PC the message is gone before a poll from here sees it.
      await page.evaluate(() => {
        new MutationObserver(() => { if (/engine stopped. Restarting it/.test(document.body.innerText)) globalThis.sawRestarting = true; })
          .observe(document.body, { childList: true, subtree: true });
      });
      process.kill(pid);
      await until(() => page.evaluate(() => globalThis.sawRestarting), 'the restarting message');
      await page.getByText(/engine stopped. Restarting it/).waitFor({ state: 'detached' });
      await until(async () => { const now = await app.evaluate(({ app: a }) => a.getAppMetrics().find((m) => m.name === 'HieriesCode engine' || m.serviceName === 'HieriesCode engine')?.pid); return now && now !== pid; }, 'a new engine');
      await page.getByText('The first answer').waitFor();
      await until(async () => (await composer(page).inputValue()) === 'half a thought', 'the draft');
      model.script = [{ content: 'The second answer' }];
      await send(page, 'go on');
      await page.getByText('The second answer').waitFor();
    } finally { await quit(app); }
  });

  test('quitting while a reply runs asks first', async (t) => {
    const model = await startModel();
    t.after(() => model.close());
    const f = folders({ modelUrl: model.url });
    const { app, page } = await launch(f, { state: { lastFolder: f.project } });
    const proc = app.process();
    let release;
    model.hold = new Promise((r) => { release = r; });
    const n = model.requests.length;
    await send(page, 'long work');
    await until(() => model.requests.length > n, 'the request');
    await app.evaluate(({ app: a, dialog }) => { globalThis.asked = 0; dialog.showMessageBox = async () => { globalThis.asked++; return { response: globalThis.asked === 1 ? 1 : 0 }; }; a.quit(); });
    await until(() => app.evaluate(() => globalThis.asked === 1), 'the question');
    assert.equal(await visible(app), true, '"Keep running" keeps the app open');
    const gone = new Promise((r) => proc.once('exit', r));
    await app.evaluate(({ app: a }) => { setImmediate(() => a.quit()); });
    await gone;
    release(); model.hold = null;
  });
});
