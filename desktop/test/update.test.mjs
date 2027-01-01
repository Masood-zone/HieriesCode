// Which GitHub release counts as an update. Runs in plain Node, with an empty stand-in for electron.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve: (s, c, next) => (s === 'electron' ? { url: 'data:text/javascript,export const app = {}, net = {}', shortCircuit: true } : next(s, c)) });
const { newestRelease } = await import('../dist/main/update.js');
const tag = (tag_name, more) => ({ tag_name, draft: false, prerelease: false, ...more });

test('finds the newest desktop release above the running version', () => {
  const list = [tag('v9.0.0'), tag('desktop-v1.2.0'), tag('desktop-v1.10.0'), tag('desktop-v1.9.9')];
  assert.deepEqual(newestRelease(list, '1.0.0'), { version: '1.10.0', url: 'https://github.com/Masood-zone/HieriesCode/releases/tag/desktop-v1.10.0' });
  assert.equal(newestRelease(list, '1.10.0'), null);
  assert.equal(newestRelease(list, '2.0.0'), null);
});

test('ignores drafts, previews, odd tags and answers that are not a list', () => {
  const list = [tag('desktop-v2.0.0', { draft: true }), tag('desktop-v2.0.0', { prerelease: true }), tag('desktop-v2.0.0-beta'), tag('desktop-v2.0.0/../x'), null, {}];
  assert.equal(newestRelease(list, '1.0.0'), null);
  assert.equal(newestRelease({ message: 'API rate limit exceeded' }, '1.0.0'), null);
});
