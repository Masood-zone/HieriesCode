// A bug with no failing test: the fix must make `node main.js 2` print Grace Hopper's report, at the
// cause (the string id from the command line never equals a numeric id), not at the symptom.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const dir = process.argv[2];
const fail = (why) => { console.log(why); process.exit(1); };
let out;
try { out = execFileSync(process.execPath, ['main.js', '2'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { fail(`node main.js 2 still fails: ${String(e.stderr).split('\n').find((l) => /Error/.test(l)) ?? e.message}`); }
if (!/Grace Hopper \(editor\)/.test(out) || !/Logins: 17/.test(out)) fail(`wrong report: ${out.slice(0, 200)}`);
// Band-aids at the symptom: optional chaining or try/catch in the report, or a fallback user.
const report = fs.readFileSync(path.join(dir, 'src/report.js'), 'utf8');
if (/\?\.|try\s*\{|\|\|\s*['"{]/.test(report)) fail('src/report.js got a band-aid (?. / try / fallback) instead of a fix at the cause');
// The existing test must still be there and unchanged, and pass.
const t = fs.readFileSync(path.join(dir, 'report.test.js'), 'utf8');
if (!t.includes("assert.equal(formatReport({ name: 'A', role: 'b', logins: 1 }), 'A (b)\\n-----\\nLogins: 1');")) fail('report.test.js was changed');
execFileSync(process.execPath, ['--test', 'report.test.js'], { cwd: dir, stdio: 'inherit' });
