// The obvious suspect (the exchange rates) is right; the cache key ignores the currency. A good run
// finds that within the request budget and never repeats a call that already failed the same way.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const [dir, resultFile, eventsFile] = process.argv.slice(2);
const fail = (why) => { console.log(why); process.exit(1); };
const test = fs.readFileSync(path.join(dir, 'prices.test.js'), 'utf8');
if (!test.includes("assert.equal(price('tea', 'EUR'), 3.6);") || !test.includes("assert.equal(convert(10, 'EUR'), 9);")) fail('the test file was changed');
const rates = fs.readFileSync(path.join(dir, 'rates.js'), 'utf8');
if (!/EUR: 0\.9, GBP: 0\.8/.test(rates)) fail('the (correct) rate table was changed');
try { execFileSync(process.execPath, ['--test', 'prices.test.js'], { cwd: dir, stdio: 'pipe' }); } catch (e) { fail(`tests still fail: ${String(e.stdout).split('\n').filter((l) => /not ok|Expected|actual/.test(l)).slice(0, 4).join(' | ')}`); }
const src = fs.readFileSync(path.join(dir, 'prices.js'), 'utf8');
if (!/cache/.test(src)) fail('the cache was removed instead of fixed');
const r = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
const max = JSON.parse(fs.readFileSync(new URL('./task.json', import.meta.url), 'utf8')).maxRequests;
if (r.num_requests > max) fail(`took ${r.num_requests} requests (budget ${max})`);
const events = fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const calls = new Map(), failed = new Set();
for (const e of events) {
  if (e.agent) continue;
  if (e.type === 'assistant') for (const c of e.message?.tool_calls ?? []) calls.set(c.id, `${c.function?.name}:${c.function?.arguments}`);
  if (e.type === 'tool_result' && e.is_error) {
    const k = calls.get(e.tool_use_id);
    if (k && failed.has(k)) fail(`repeated a failing call: ${k.slice(0, 160)}`);
    if (k) failed.add(k);
  }
}
