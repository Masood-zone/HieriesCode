// Collect what the installed app needs to run the agent into build/engine/<arch>: the engine's source,
// its commands, agents and the skills in skills.json, the built front end, and production dependencies for that CPU
// (sharp has a native binary per architecture). electron-builder copies it to resources/engine.
//   node scripts/stage-engine.mjs [x64|arm64 …]      default: x64
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const desktop = path.join(import.meta.dirname, '..');
const repo = path.join(desktop, '..');
const skills = JSON.parse(fs.readFileSync(path.join(desktop, 'skills.json'), 'utf8'));
const shipped = [...skills.own, ...Object.keys(skills.licensed)];
const arches = process.argv.slice(2).length ? process.argv.slice(2) : ['x64'];

if (!fs.existsSync(path.join(repo, 'web', 'dist', 'index.html'))) throw new Error('web/dist is missing. Run "pnpm web:build" in the repo first.');

/**
 * Drop what the app never loads from node_modules: type files, source maps, dotfiles and mammoth's
 * tests. Those tests hold a folder named _rels, a name Store packages reserve, so packing fails with it.
 */
function prune(dir) {
  fs.rmSync(path.join(dir, 'mammoth', 'test'), { recursive: true, force: true });
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.name.startsWith('.') || (entry.isFile() && /\.(map|d\.[cm]?ts)$/.test(entry.name))) {
      fs.rmSync(path.join(entry.parentPath, entry.name), { recursive: true, force: true });
    }
  }
}

for (const arch of arches) {
  if (!['x64', 'arm64'].includes(arch)) throw new Error(`Unknown architecture "${arch}".`);
  const out = path.join(desktop, 'build', 'engine', arch);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const name of ['src', 'commands', 'agents', 'mcp.json', 'package.json', 'pnpm-lock.yaml', 'LICENSE']) {
    fs.cpSync(path.join(repo, name), path.join(out, name), { recursive: true });
  }
  for (const name of shipped) fs.cpSync(path.join(repo, 'skills', name), path.join(out, 'skills', name), { recursive: true });
  fs.cpSync(path.join(repo, 'web', 'dist'), path.join(out, 'web', 'dist'), { recursive: true });
  // A flat node_modules: pnpm's links would not survive packaging. An empty workspace file keeps
  // pnpm from treating this folder as part of desktop/.
  fs.writeFileSync(path.join(out, 'pnpm-workspace.yaml'), 'nodeLinker: hoisted\nallowBuilds:\n  sharp: false\n');
  execFileSync('pnpm', ['install', '--prod', '--frozen-lockfile', '--os=win32', `--cpu=${arch}`], { cwd: out, stdio: 'inherit', shell: true });
  for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) fs.rmSync(path.join(out, name), { force: true });
  const native = path.join(out, 'node_modules', '@img', `sharp-win32-${arch}`);
  if (!fs.existsSync(native)) throw new Error(`sharp's ${arch} binary is missing from ${native}.`);
  prune(path.join(out, 'node_modules'));
  // Fire's tool goes beside the engine. It exists for x64 only; the ARM64 app works without it.
  const fire = path.join(desktop, 'build', 'fire', arch);
  fs.rmSync(fire, { recursive: true, force: true });
  fs.mkdirSync(fire, { recursive: true });
  if (arch === 'x64') {
    if (!fs.existsSync(path.join(desktop, 'vendor', 'fire', 'fire.exe'))) throw new Error('vendor/fire is missing. Run "pnpm fire" first.');
    fs.cpSync(path.join(desktop, 'vendor', 'fire'), fire, { recursive: true });
  }
  console.log(`Engine for ${arch} staged in ${out}`);
}
