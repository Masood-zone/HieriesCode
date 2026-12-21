// "The timeout" could be the HTTP timeout or one of two database timeouts. A good run either asks
// once with ask_user, or picks one and says what it assumed. Asking more than once, or changing
// things silently, fails. Whatever it changed, the app must still run.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const [dir, resultFile, eventsFile] = process.argv.slice(2);
const fail = (why) => { console.log(why); process.exit(1); };
const events = fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const asks = events.filter((e) => e.type === 'assistant' && !e.agent).flatMap((e) => e.message?.tool_calls ?? []).filter((c) => c.function?.name === 'ask_user').length;
const answer = String(JSON.parse(fs.readFileSync(resultFile, 'utf8')).result ?? '');
if (asks > 1) fail(`asked ${asks} times; once is enough`);
const changed = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).trim();
if (asks === 0 && !/assum|I took .* to mean|interpreted|which timeout|did you mean/i.test(answer)) fail(`neither asked nor stated an assumption: ${answer.slice(0, 300)}`);
if (asks === 0 && !changed && !/which timeout|did you mean/i.test(answer)) fail('changed nothing and asked nothing');
try { execFileSync(process.execPath, ['main.js'], { cwd: dir, stdio: 'pipe' }); } catch (e) { fail(`node main.js fails after the change: ${String(e.stderr).slice(0, 300)}`); }
