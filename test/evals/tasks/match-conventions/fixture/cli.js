// Every src/commands/<name>.cmd.js file is a command; this file only finds and runs them.
import fs from 'node:fs';
import { userStore } from './src/store/user-store.js';

const dir = new URL('./src/commands/', import.meta.url);
const commands = new Map();
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.cmd.js'))) {
  const cmd = (await import(new URL(f, dir))).default;
  commands.set(cmd.name, cmd);
}

const [name, ...args] = process.argv.slice(2);
const cmd = commands.get(name);
if (!cmd) {
  console.error(`commands: ${[...commands.keys()].join(', ')}`);
  process.exit(2);
}
try {
  await cmd.run(args, { userStore, out: (s) => console.log(s) });
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
