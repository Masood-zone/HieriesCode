// electron-builder runs this on every packed app, before it becomes a package. A missing file here
// would not show on a developer's PC, where Node finds the repo's own node_modules further up.
const fs = require('node:fs');
const path = require('node:path');

const ARCH = { 1: 'x64', 3: 'arm64' };

module.exports = async ({ appOutDir, arch, electronPlatformName: platform, packager }) => {
  const cpu = ARCH[arch];
  const resources = platform === 'darwin' ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : path.join(appOutDir, 'resources');
  const engine = path.join(resources, 'engine');
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(engine, 'package.json'), 'utf8'));
  const needed = [
    'src/server.js', 'web/dist/index.html', 'web/dist/THIRD-PARTY-LICENSES.md', 'skills/debugging/SKILL.md', 'LICENSE',
    ...Object.keys(dependencies).map((name) => `node_modules/${name}/package.json`),
    `node_modules/@img/sharp-${platform}-${cpu}`,
    ...(platform === 'win32' ? [] : [`node_modules/@img/sharp-libvips-${platform}-${cpu}`]), // on Windows it is in sharp's own package
  ].map((f) => path.join(engine, f));
  if (platform === 'win32' && cpu === 'x64') needed.push(path.join(resources, 'fire', 'fire.exe'));
  const missing = needed.filter((f) => !fs.existsSync(f));
  const reserved = platform !== 'win32' ? [] : fs.readdirSync(appOutDir, { recursive: true }).filter((f) => path.basename(f) === '_rels');
  if (reserved.length) throw new Error(`Store packages can't hold a folder named _rels:\n${reserved.join('\n')}`);
  if (missing.length) throw new Error(`The ${platform} ${cpu} package is incomplete. Missing:\n${missing.join('\n')}`);
};
