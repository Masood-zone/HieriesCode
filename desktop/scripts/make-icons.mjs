// Draws the tray icons from the halo H (assets/icon.svg in the repo), without its wings: they blur at
// 16 px. Three states, each for light and dark taskbars, at every scale Windows uses.
//   idle: the H and its halo · working: a gold dot · needs-you: a red dot
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.join(import.meta.dirname, '..');
const sharp = createRequire(path.join(root, '..', 'package.json'))('sharp');
const out = path.join(root, 'assets', 'icons', 'tray');
const SCALES = [1, 1.25, 1.5, 2, 2.5, 3];
const INK = { light: '#14213D', dark: '#F5F1E6' }; // named after the taskbar they sit on
const HALO = { light: '#B58A2A', dark: '#E8C468' };
const DOT = { working: '#E0A82E', 'needs-you': '#E5484D' };

const svg = (taskbar, dot) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="20 16 88 88">
  <defs><mask id="m"><rect x="0" y="0" width="128" height="128" fill="#fff"/>${dot ? '<circle cx="90" cy="86" r="22" fill="#000"/>' : ''}</mask></defs>
  <g mask="url(#m)">
    <path d="M64 16Q66 26 75 28Q66 30 64 40Q62 30 53 28Q62 26 64 16Z" fill="${HALO[taskbar]}"/>
    <g fill="${INK[taskbar]}"><rect x="34" y="46" width="17" height="56" rx="3"/><rect x="77" y="46" width="17" height="56" rx="3"/><rect x="50" y="67" width="28" height="14"/></g>
  </g>
  ${dot ? `<circle cx="90" cy="86" r="17" fill="${dot}"/>` : ''}
</svg>`;

fs.mkdirSync(out, { recursive: true });
await Promise.all(Object.keys(INK).flatMap((taskbar) => ['idle', 'working', 'needs-you'].flatMap((look) => SCALES.map((scale) =>
  sharp(Buffer.from(svg(taskbar, DOT[look])), { density: 600 }).resize(Math.round(16 * scale)).png()
    .toFile(path.join(out, `${look}-${taskbar}${scale === 1 ? '' : `@${scale}x`}.png`))))));
console.log(`Tray icons written to ${path.relative(process.cwd(), out)}`);
