import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReport } from './src/report.js';

test('formatReport underlines the title', () => {
  assert.equal(formatReport({ name: 'A', role: 'b', logins: 1 }), 'A (b)\n-----\nLogins: 1');
});
