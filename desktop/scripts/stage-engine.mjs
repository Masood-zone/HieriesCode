// Collect what the installed app needs to run the agent into build/engine/<system>/<arch>: the engine's source,
// its commands, agents and the skills in skills.json, the built front end, and production dependencies for that
// system and CPU (sharp has a native binary for each). electron-builder copies it to resources/engine.
//   node scripts/stage-engine.mjs <win|mac|linux> <x64|arm64>      the system names are electron-builder's
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const desktop = path.join(import.meta.dirname, '..');
const repo = path.join(desktop, '..');
const skills = JSON.parse(fs.readFileSync(path.join(desktop, 'skills.json'), 'utf8'));
const shipped = [...skills.own, ...Object.keys(skills.licensed)];
const [system, arch] = process.argv.slice(2);
const platform = { win: 'win32', mac: 'darwin', linux: 'linux' }[system];
if (!platform || !['x64', 'arm64'].includes(arch)) throw new Error('Usage: node scripts/stage-engine.mjs <win|mac|linux> <x64|arm64>');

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

const out = path.join(desktop, 'build', 'engine', system, arch);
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
const libc = system === 'linux' ? ['--libc=glibc'] : [];
execFileSync('pnpm', ['install', '--prod', '--frozen-lockfile', `--os=${platform}`, `--cpu=${arch}`, ...libc], { cwd: out, stdio: 'inherit', shell: true });
for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) fs.rmSync(path.join(out, name), { force: true });
const native = path.join(out, 'node_modules', '@img', `sharp-${platform}-${arch}`);
if (!fs.existsSync(native)) throw new Error(`sharp's binary is missing: ${native}`);
prune(path.join(out, 'node_modules'));
// Fire's tool goes beside the engine. It exists for Windows x64 only; the other apps work without it.
const fire = path.join(desktop, 'build', 'fire', system, arch);
fs.rmSync(fire, { recursive: true, force: true });
fs.mkdirSync(fire, { recursive: true });
if (system === 'win' && arch === 'x64') {
  if (!fs.existsSync(path.join(desktop, 'vendor', 'fire', 'fire.exe'))) throw new Error('vendor/fire is missing. Run "pnpm fire" first.');
  fs.cpSync(path.join(desktop, 'vendor', 'fire'), fire, { recursive: true });
}
console.log(`Engine for ${system} ${arch} staged in ${out}`);
