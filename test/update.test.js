// performUpdate / selfUpdate against a fake git install (a local "remote"), plus npm via a fake npm on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeRepo } from './helpers-update.js';

process.env.HIERIES_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-upd-home-'));
process.env.NO_COLOR = '1';
const { performUpdate, checkForUpdate } = await import('../src/update.js');

test('git: already up to date reports changed=false', async () => {
  const r = fakeRepo();
  const res = await performUpdate(r.install);
  assert.deepEqual({ ok: res.ok, changed: res.changed, from: res.from, to: res.to, mode: res.mode }, { ok: true, changed: false, from: '1.0.0', to: '1.0.0', mode: 'git' });
});

test('git: pulls a newer version and reports from/to', async () => {
  const r = fakeRepo();
  r.publish('1.1.0');
  const steps = [];
  const res = await performUpdate(r.install, { onStep: (m) => steps.push(m) });
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  assert.equal(res.from, '1.0.0');
  assert.equal(res.to, '1.1.0');
  assert.ok(steps.some((s) => /git/.test(s)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.install, 'package.json'), 'utf8')).version, '1.1.0');
});

test('git: a dirty checkout is refused with a hint and nothing changes', async () => {
  const r = fakeRepo();
  r.publish('1.1.0');
  fs.writeFileSync(path.join(r.install, 'package.json'), JSON.stringify({ name: 'fake-hchat', version: '1.0.0', dirty: true }));
  const res = await performUpdate(r.install);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'dirty');
  assert.match(res.error, /uncommitted/);
  assert.match(res.hint, /stash/);
});

test('git: an unreachable remote is a network/git error, not a crash', async () => {
  const r = fakeRepo();
  r.sh(`git remote set-url origin "${path.join(r.root, 'missing.git')}"`, r.install);
  const res = await performUpdate(r.install);
  assert.equal(res.ok, false);
  assert.ok(['git', 'network'].includes(res.code));
  assert.ok(res.error.length > 0);
});

test('git: a built web app that cannot be rebuilt only warns', async () => {
  const r = fakeRepo();
  const work = path.join(r.root, 'work');
  fs.mkdirSync(path.join(work, 'web'));
  fs.writeFileSync(path.join(work, 'web', 'package.json'), JSON.stringify({ name: 'w', version: '0.0.0', scripts: { build: 'node -e "process.exit(1)"' } }));
  r.publish('1.2.0');
  fs.mkdirSync(path.join(r.install, 'web', 'dist'), { recursive: true }); // built before: dist is untracked
  const res = await performUpdate(r.install);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.to, '1.2.0');
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /web app could not be rebuilt/);
});

test('concurrent updates share one run', async () => {
  const r = fakeRepo();
  r.publish('1.1.0');
  const [a, b] = await Promise.all([performUpdate(r.install), performUpdate(r.install)]);
  assert.strictEqual(a, b);
  assert.equal(a.ok, true);
});

test('npm: installs the newer version with a fake npm', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-npm-'));
  const install = path.join(dir, 'pkg');
  fs.mkdirSync(install);
  fs.writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: 'fake-hchat', version: '1.0.0' }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nif [ "$1" = view ]; then echo 2.0.0; exit 0; fi\nif [ "$1" = install ]; then echo '{"name":"fake-hchat","version":"2.0.0"}' > "${install}/package.json"; exit 0; fi\nexit 1\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + oldPath;
  try {
    const res = await performUpdate(install);
    assert.deepEqual({ ok: res.ok, mode: res.mode, from: res.from, to: res.to, changed: res.changed }, { ok: true, mode: 'npm', from: '1.0.0', to: '2.0.0', changed: true });
    // Same version on npm: nothing to do.
    const again = await performUpdate(install);
    assert.equal(again.changed, false);
    // npm install failing is reported with the fallback command.
    fs.writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: 'fake-hchat', version: '1.0.0' }));
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nif [ "$1" = view ]; then echo 2.0.0; exit 0; fi\necho "EACCES: permission denied" >&2; exit 1\n', { mode: 0o755 });
    const bad = await performUpdate(install);
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'install');
    assert.match(bad.hint, /npm install -g fake-hchat@latest/);
  } finally { process.env.PATH = oldPath; }
});

test('checkForUpdate sees a new commit on the remote', async () => {
  const r = fakeRepo();
  const cache = path.join(r.root, 'cache.json');
  assert.equal(await checkForUpdate(r.install, cache), false);
  r.publish('1.3.0');
  assert.equal(await checkForUpdate(r.install, cache, { maxAgeMs: 0 }), true);
});
