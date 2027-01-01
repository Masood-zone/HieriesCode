// Files tsc doesn't emit: the engine host is plain JavaScript, like the engine it loads.
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
fs.mkdirSync(path.join(root, 'dist', 'engine'), { recursive: true });
fs.copyFileSync(path.join(root, 'src', 'engine', 'host.mjs'), path.join(root, 'dist', 'engine', 'host.mjs'));
