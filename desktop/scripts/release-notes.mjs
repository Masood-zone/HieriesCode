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

Download \`HieriesCode-Setup-${version}-x64.exe\` below and run it. It needs 64-bit Windows 10 (version 1809) or newer.

The installer is not code-signed yet, so Windows may warn about an unknown publisher. To check that your download is the file built here, compare \`Get-FileHash HieriesCode-Setup-${version}-x64.exe\` with \`SHA256SUMS.txt\`.`);
