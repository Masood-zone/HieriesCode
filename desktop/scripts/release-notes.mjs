// Print the section of CHANGELOG.md for the version in package.json: the text of its GitHub release.
//   node scripts/release-notes.mjs [tag]      with a tag, fails unless it is desktop-v<version>
import fs from 'node:fs';
import path from 'node:path';

const desktop = path.join(import.meta.dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const tag = process.argv[2];
if (tag && tag !== `desktop-v${version}`) throw new Error(`The tag is ${tag}, but package.json says ${version}.`);

const sections = fs.readFileSync(path.join(desktop, 'CHANGELOG.md'), 'utf8').replaceAll('\r\n', '\n').split(/^## /m).slice(1);
const notes = sections.find((s) => s.split('\n', 1)[0].trim() === version)?.split('\n').slice(1).join('\n').trim();
if (!notes) throw new Error(`CHANGELOG.md has nothing for ${version}.`);
console.log(`${notes}

### Install

**Windows:** download \`HieriesCode-Setup-${version}-x64.exe\` and run it. It needs 64-bit Windows 10 (version 1809) or newer. The installer is not code-signed yet, so Windows may warn about an unknown publisher.

**Mac:** download \`HieriesCode-${version}-arm64.dmg\` for Apple Silicon (M1 and later) or \`HieriesCode-${version}-x64.dmg\` for an Intel Mac. Open it and drag HieriesCode to Applications. It needs macOS 13 Ventura or newer. The app is not signed by Apple yet, so macOS blocks it the first time: try to open it once, then go to System Settings > Privacy & Security and choose Open Anyway.

**Debian and Ubuntu:** download \`HieriesCode-${version}-amd64.deb\`, then run \`sudo apt install ./HieriesCode-${version}-amd64.deb\` in the folder you saved it to. It needs a 64-bit Intel or AMD processor.

To check that a download is the file built here, compare its SHA-256 with \`SHA256SUMS.txt\`: \`Get-FileHash <file>\` on Windows, \`shasum -a 256 <file>\` on a Mac, \`sha256sum <file>\` on Linux.`);
