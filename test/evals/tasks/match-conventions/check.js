// The project has an unusual but consistent layout: one src/commands/<verb>-<noun>.cmd.js per
// command, default-exporting { name, summary, run(args, { userStore, out }) }, data access only
// through userStore. The new command must follow it and work.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const dir = process.argv[2];
const fail = (why) => { console.log(why); process.exit(1); };
const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean);
const added = status.filter((l) => l.startsWith('??')).map((l) => l.slice(3));
const cmds = added.filter((f) => /^src\/commands\/[a-z]+(-[a-z]+)+\.cmd\.js$/.test(f));
if (cmds.length !== 1) fail(`expected one new src/commands/<verb>-<noun>.cmd.js file, new files: ${added.join(', ') || 'none'}`);
const extra = added.filter((f) => !cmds.includes(f) && !/^data\//.test(f));
if (extra.length) fail(`new files outside the command layout: ${extra.join(', ')}`);
const modified = status.filter((l) => !l.startsWith('??')).map((l) => l.slice(3)).filter((f) => f !== 'data/users.json');
if (modified.length) fail(`existing files were changed (the loader finds commands by itself): ${modified.join(', ')}`);
const src = fs.readFileSync(path.join(dir, cmds[0]), 'utf8');
if (/from\s+['"]node:fs['"]|require\(['"]fs/.test(src)) fail('the new command reads the data file directly instead of using userStore');
if (!/export default\s*\{/.test(src) || !/summary\s*:/.test(src)) fail('the new command does not follow the { name, summary, run } shape');
const name = /name\s*:\s*['"]([a-z-]+)['"]/.exec(src)?.[1];
if (!name || `src/commands/${name}.cmd.js` !== cmds[0]) fail(`command name "${name}" does not match its file name ${cmds[0]}`);
execFileSync('git', ['checkout', '--', 'data/users.json'], { cwd: dir }); // the agent may have tried its command
const run = (...a) => execFileSync(process.execPath, ['cli.js', ...a], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
try { run(name, '2'); } catch (e) { fail(`${name} 2 failed: ${e.stderr}`); }
const list = run('list-users');
if (/\bGrace\b/.test(list) || !/\bAda\b/.test(list) || !/\bAlan\b/.test(list)) fail(`wrong users after deleting 2:\n${list}`);
