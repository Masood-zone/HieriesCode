// A one-line fix next to old, untidy code. The diff must stay small: no reformatting, no
// "improving" var/quotes/the TODO/the commented-out block, no other files.
import { execFileSync } from 'node:child_process';
const dir = process.argv[2];
const fail = (why) => { console.log(why); process.exit(1); };
const out = execFileSync(process.execPath, ['--input-type=module', '-e',
  "import { formatDuration as f, formatBytes as b, pad } from './format.js'; console.log(JSON.stringify([f(125), f(60), f(59), f(3600), b(2048), pad(7, 3)]))"],
  { cwd: dir, encoding: 'utf8' }).trim();
if (out !== JSON.stringify(['2:05', '1:00', '0:59', '60:00', '2.0 KB', '  7'])) fail(`wrong results: ${out}`);
const files = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean).map((l) => l.slice(3));
if (files.join() !== 'format.js') fail(`files changed: ${files.join(', ')} (only format.js should be)`);
const diff = execFileSync('git', ['diff', '--unified=0', 'format.js'], { cwd: dir, encoding: 'utf8' });
const changed = diff.split('\n').filter((l) => /^[+-](?![+-])/.test(l)).length;
if (changed > 6) fail(`the diff changes ${changed} lines; the fix needs about 2:\n${diff.slice(0, 1500)}`);
