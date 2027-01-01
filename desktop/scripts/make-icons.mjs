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
// macOS takes black, see-through "template" images and colours them to suit the menu bar. A dot can't have
// its own colour there, so working is a ring and needs-you a full dot.
const MAC_DOT = {
  working: '<circle cx="90" cy="86" r="13" fill="none" stroke="#000" stroke-width="8"/>',
  'needs-you': '<circle cx="90" cy="86" r="17" fill="#000"/>',
};
const macSvg = (look) => svg('light', DOT[look]).replace(/<circle cx="90" cy="86" r="17"[^>]*\/>/, MAC_DOT[look] ?? '')
  .replaceAll(INK.light, '#000').replaceAll(HALO.light, '#000');
await Promise.all(['idle', 'working', 'needs-you'].flatMap((look) => [1, 2, 3].map((scale) =>
  sharp(Buffer.from(macSvg(look)), { density: 600 }).resize(18 * scale).png().toFile(path.join(out, `${look}Template${scale === 1 ? '' : `@${scale}x`}.png`)))));
console.log(`Tray icons written to ${path.relative(process.cwd(), out)}`);

// The app icon and the Store package's tiles, from the same artwork. Tiles are see-through: Windows
// paints them on the navy backgroundColor in electron-builder.yml. The taskbar shows the "unplated"
// ones without that colour, so those keep the icon's own rounded square.
const icon = fs.readFileSync(path.join(root, '..', 'assets', 'icon.svg'), 'utf8');
const small = fs.readFileSync(path.join(root, '..', 'assets', 'icon-small.svg'), 'utf8');
const mark = icon.replace(/<rect width="128" height="128"[^>]*\/>/, '');
if (mark === icon) throw new Error('assets/icon.svg changed: its background was not found.');
const appx = path.join(root, 'build', 'appx');
fs.mkdirSync(appx, { recursive: true });
const draw = (svgText, size) => sharp(Buffer.from(svgText), { density: 600 }).resize(size, size).png().toBuffer();

/** The mark in the middle of a w × h tile, taking up `share` of its height. */
async function tile(name, w, h, share) {
  for (const scale of [100, 125, 150, 200, 400]) {
    const [W, H] = [w, h].map((n) => Math.round((n * scale) / 100));
    await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await draw(mark, Math.round(H * share)), gravity: 'centre' }]).png().toFile(path.join(appx, `${name}.scale-${scale}.png`));
  }
}
await Promise.all([
  tile('SmallTile', 71, 71, 0.9), tile('Square150x150Logo', 150, 150, 0.7), tile('Wide310x150Logo', 310, 150, 0.7),
  tile('LargeTile', 310, 310, 0.6), tile('Square44x44Logo', 44, 44, 1), tile('StoreLogo', 50, 50, 1),
  ...[16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256].flatMap((size) => ['', '_altform-unplated', '_altform-lightunplated'].map(async (form) =>
    fs.writeFileSync(path.join(appx, `Square44x44Logo.targetsize-${size}${form}.png`), await draw(form ? (size <= 32 ? small : icon) : mark, size)))),
  draw(icon, 1024).then((png) => fs.writeFileSync(path.join(root, 'build', 'icon.png'), png)), // the .exe and the backup installer
]);
console.log(`App icon and tiles written to ${path.relative(process.cwd(), path.join(root, 'build'))}`);
