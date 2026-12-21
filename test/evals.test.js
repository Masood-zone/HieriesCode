// The eval runner's helpers, without a model: failure modes from events, and the --compare report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failureModes, compare, summary } from './evals/run.js';

const call = (id, name, args) => ({ type: 'assistant', message: { tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] } });
const result = (id, name, isError, content = '') => ({ type: 'tool_result', tool_use_id: id, name, is_error: isError, content });

test('failureModes counts repeats, edit misses and a missing check after the last write', () => {
  const events = [
    call('a', 'run_command', { command: 'node --test' }), result('a', 'run_command', true),
    call('b', 'edit_file', { path: 'x.js', old_text: 'q' }), result('b', 'edit_file', true, 'old_text was not found in the file.'),
    call('c', 'run_command', { command: 'node --test' }), result('c', 'run_command', true),
    call('d', 'write_file', { path: 'x.js' }), result('d', 'write_file', false),
  ];
  assert.deepEqual(failureModes(events, { pass: false }), { repeatedCalls: 1, repeatedErrors: 1, editMisses: 1, noVerify: true, noChanges: false });
  assert.equal(failureModes([...events, call('e', 'run_command', { command: 'node --test' }), result('e', 'run_command', false)]).noVerify, false);
  assert.equal(failureModes([], { pass: false }).noChanges, true);
});

test('compare reports pass-rate, token and failure-mode changes per model', () => {
  const row = (task, pass, tok, f = {}) => ({ task, model: 'm', pass, inTokens: tok, outTokens: 0, cachedTokens: 0, requests: 3, ms: 1000, retries: 0, failures: { repeatedCalls: 0, repeatedErrors: 0, editMisses: 0, noVerify: false, noChanges: false, ...f } });
  const before = summary([row('a', false, 1000, { repeatedErrors: 2 }), row('b', true, 1000)]);
  const after = summary([row('a', true, 900), row('b', true, 900)]);
  const text = compare(before, after);
  assert.match(text, /pass rate\s+1\/2 -> 2\/2\s+\(\+50 pts\)/);
  assert.match(text, /tok\/pass\s+2,000 -> 900 \(-55%\)/);
  assert.match(text, /repeatedErrors\s+2 -> 0/);
  assert.match(text, /task a\s+0\/1 -> 1\/1/);
});
