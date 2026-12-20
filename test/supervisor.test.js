// The `h-chat web` supervisor: restart on the restart code, back off on crashes, give up, forward signals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { superviseWeb, RESTART_CODE } from '../src/supervisor.js';

/** A fake spawn: each child is scripted as { code, ready?: port, afterMs }. */
function fakeSpawn(plans) {
  const calls = [];
  const spawnFn = (exe, args, o) => {
    const child = new EventEmitter();
    const plan = plans[calls.length] ?? { code: 0 };
    calls.push({ args, env: o.env, child });
    child.kill = (sig) => { child.killed = sig; setTimeout(() => child.emit('exit', 0, sig), 0); };
    setTimeout(() => {
      if (plan.ready) child.emit('message', { type: 'ready', port: plan.ready });
      if (plan.code !== undefined) setTimeout(() => child.emit('exit', plan.code, null), plan.afterMs ?? 0);
    }, 0);
    return child;
  };
  return { spawnFn, calls };
}
const sig = () => new EventEmitter();

test('restarts on the restart code with the same token and the port the child reported', async () => {
  const { spawnFn, calls } = fakeSpawn([{ ready: 5123, code: RESTART_CODE }, { ready: 5123, code: 0 }]);
  const code = await superviseWeb({ script: 'cli.js', args: ['web', '--no-open'], token: 'tok', spawnFn, signalTarget: sig(), backoffMs: 1 });
  assert.equal(code, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].env.HIERIES_WEB_TOKEN, 'tok');
  assert.equal(calls[1].env.HIERIES_WEB_TOKEN, 'tok');
  assert.equal(calls[0].env.HIERIES_WEB_RESTARTED, undefined);
  assert.equal(calls[1].env.HIERIES_WEB_RESTARTED, '1');
  assert.deepEqual(calls[1].args.slice(-2), ['--port', '5123']);
  assert.equal(calls[1].args.filter((a) => a === '--port').length, 1);
});

test('a crash is retried after a back-off, then a clean stop ends it', async () => {
  const { spawnFn, calls } = fakeSpawn([{ ready: 4000, code: 1 }, { ready: 4000, code: 0 }]);
  const t = Date.now();
  const code = await superviseWeb({ script: 'cli.js', args: ['web'], token: 't', spawnFn, signalTarget: sig(), backoffMs: 40 });
  assert.equal(code, 0);
  assert.equal(calls.length, 2);
  assert.ok(Date.now() - t >= 35);
});

test('gives up after repeated crashes', async () => {
  const { spawnFn, calls } = fakeSpawn(Array.from({ length: 20 }, () => ({ ready: 4000, code: 3 })));
  const code = await superviseWeb({ script: 'cli.js', token: 't', spawnFn, signalTarget: sig(), backoffMs: 1, maxCrashes: 3 });
  assert.equal(code, 3);
  assert.equal(calls.length, 4);
});

test('a child that never came up (bad flag, port refused) is not retried', async () => {
  const { spawnFn, calls } = fakeSpawn([{ code: 1 }]);
  const code = await superviseWeb({ script: 'cli.js', token: 't', spawnFn, signalTarget: sig(), backoffMs: 1 });
  assert.equal(code, 1);
  assert.equal(calls.length, 1);
});

test('endless restart requests are cut off too', async () => {
  const { spawnFn, calls } = fakeSpawn(Array.from({ length: 20 }, () => ({ ready: 4000, code: RESTART_CODE })));
  const code = await superviseWeb({ script: 'cli.js', token: 't', spawnFn, signalTarget: sig(), maxCrashes: 3 });
  assert.equal(code, 1);
  assert.equal(calls.length, 4);
});

test('forwards SIGINT to the child and exits with its code, without restarting', async () => {
  const { spawnFn, calls } = fakeSpawn([{ ready: 4000 }]); // never exits by itself
  const target = sig();
  const p = superviseWeb({ script: 'cli.js', token: 't', spawnFn, signalTarget: target });
  await new Promise((r) => setTimeout(r, 20));
  target.emit('SIGINT');
  assert.equal(await p, 0);
  assert.equal(calls[0].child.killed, 'SIGINT');
  assert.equal(calls.length, 1);
  assert.equal(target.listenerCount('SIGINT'), 0);
});
