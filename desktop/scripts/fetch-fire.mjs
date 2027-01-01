// Download the pinned fire.exe (https://github.com/Fortifind-Company/fire, MIT) with its licence and
// third-party notices into vendor/fire. Every file must match its SHA-256 below, or nothing is kept.
// To move to a new Fire release, change VERSION and the hashes together.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const VERSION = '0.7.2';
const FILES = {
  'fire.exe': 'eb8ab390e312628e9707ca1c3dc977fe8590b495c9737a8c427e965eb308ea5c',
  LICENSE: '98e98ff363bcafc0226c369f10b60c029d84f7c894f7aa0065e7fe54f9d239fc',
  'THIRD-PARTY-NOTICES.txt': '9781f74a0f9b9a6997ffed6337092759fbffc41b65e6cfc66c976153f6091a0b',
};

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'fire');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
fs.mkdirSync(dir, { recursive: true });

for (const [name, want] of Object.entries(FILES)) {
  const file = path.join(dir, name);
  if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === want) { console.log(`${name}: already here`); continue; }
  const res = await fetch(`https://github.com/Fortifind-Company/fire/releases/download/v${VERSION}/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (got !== want) throw new Error(`${name}: SHA-256 is ${got}, expected ${want}. Not saved.`);
  fs.writeFileSync(file, buf);
  console.log(`${name}: ${buf.length} bytes, SHA-256 matches`);
}
