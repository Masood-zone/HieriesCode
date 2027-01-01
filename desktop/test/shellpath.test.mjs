// The PATH taken from the user's login shell on macOS and Linux.
import test from 'node:test';
import assert from 'node:assert/strict';
import { adoptShellPath, mergePath } from '../dist/main/shellpath.js';

const M = '__hieries_path__';

test('takes the PATH between the marks and keeps the folders it lacks', () => {
  assert.equal(mergePath(`Welcome!\n${M}\n/opt/homebrew/bin:/usr/bin\n${M}\nbye`, '/usr/bin:/extra'), '/opt/homebrew/bin:/usr/bin:/extra');
  assert.equal(mergePath('a broken profile', '/usr/bin:/bin'), '/usr/bin:/bin');
  assert.equal(mergePath(`${M}\n.:relative:/usr/bin\n${M}`, ''), '/usr/bin');
});

test('the real login shell answers, and a missing one changes nothing', { skip: process.platform === 'win32' && 'not used on Windows' }, async (t) => {
  const before = { PATH: process.env.PATH, SHELL: process.env.SHELL };
  t.after(() => Object.assign(process.env, before));
  process.env.SHELL = '/bin/bash';
  process.env.PATH = '/usr/bin:/bin:/only-here';
  await adoptShellPath();
  assert.ok(process.env.PATH.split(':').includes('/only-here'), process.env.PATH);
  assert.ok(process.env.PATH.split(':').includes('/usr/bin'));
  process.env.SHELL = '/no/such/shell';
  process.env.PATH = '/usr/bin:/bin';
  await adoptShellPath();
  assert.equal(process.env.PATH, '/usr/bin:/bin');
});
