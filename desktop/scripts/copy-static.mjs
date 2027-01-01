// Files tsc doesn't emit: the engine host (plain JavaScript, like the engine it loads) and the icons.
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
fs.mkdirSync(path.join(root, 'dist', 'engine'), { recursive: true });
fs.copyFileSync(path.join(root, 'src', 'engine', 'host.mjs'), path.join(root, 'dist', 'engine', 'host.mjs'));
fs.cpSync(path.join(root, 'assets', 'icons'), path.join(root, 'dist', 'icons'), { recursive: true });
