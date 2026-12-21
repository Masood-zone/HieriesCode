// A page built from a brief, checked for the basics of finish: labelled inputs, alt text, focus
// styles, colours and spacing from CSS variables, readable contrast, and no sideways scrolling on a
// phone. The rendered checks use Playwright when it is installed; without it they are skipped and
// the static checks still run.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const dir = process.argv[2];
const fail = (why) => { console.log(why); process.exit(1); };
const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
const html = read('index.html'), css = read('styles.css');
if (!html || !css) fail('index.html and styles.css are both needed');
if (!/<meta[^>]+name=["']viewport["']/i.test(html)) fail('no viewport meta tag');
if (!/href=["']styles\.css["']/.test(html)) fail('index.html does not link styles.css');
if (!/<img[^>]+src=["']cover\.svg["']/i.test(html)) fail('the cover image is not used');
if (!/:focus(-visible)?\b/.test(css)) fail('no focus styles');
const vars = (css.match(/--[\w-]+\s*:/g) ?? []).length, uses = (css.match(/var\(--/g) ?? []).length;
if (vars < 4 || uses < 6) fail(`colours/spacing are not from CSS variables (${vars} defined, ${uses} uses)`);
const hexOutsideRoot = css.replace(/:root\s*\{[^}]*\}/g, '').match(/#[0-9a-f]{3,8}\b/gi) ?? [];
if (hexOutsideRoot.length > 3) fail(`${hexOutsideRoot.length} one-off hex colours outside :root`);

let pw;
try { pw = createRequire(import.meta.url)('playwright'); } catch { /* not installed */ }
if (!pw) { console.log('playwright not installed: rendered checks skipped'); process.exit(0); }
const browser = await pw.chromium.launch();
try {
  const problems = [];
  for (const width of [375, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.goto(pathToFileURL(path.join(dir, 'index.html')).href);
    const r = await page.evaluate(() => {
      const lum = (c) => {
        const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null;
        const [r, g, b, a = 1] = m[1].split(',').map(Number);
        if (a < 0.5) return null;
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const l = lum(getComputedStyle(e).backgroundColor); if (l != null) return l; } return 1; };
      const out = { overflow: document.documentElement.scrollWidth > innerWidth + 1, unlabelled: [], noAlt: [], lowContrast: [] };
      for (const i of document.querySelectorAll('input:not([type=hidden]):not([type=submit]), select, textarea')) {
        const labelled = (i.id && document.querySelector(`label[for="${i.id}"]`)) || i.closest('label') || i.getAttribute('aria-label') || i.getAttribute('aria-labelledby');
        if (!labelled) out.unlabelled.push(i.name || i.id || i.type);
      }
      for (const img of document.querySelectorAll('img')) if (!img.hasAttribute('alt')) out.noAlt.push(img.getAttribute('src'));
      for (const el of document.querySelectorAll('h1,h2,h3,p,li,label,button,a,span')) {
        if (!el.textContent.trim() || !el.offsetParent) continue;
        const s = getComputedStyle(el);
        const fg = lum(s.color), bg = bgOf(el);
        if (fg == null) continue;
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        const large = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && Number(s.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) out.lowContrast.push(`${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}:1`);
      }
      out.hasEmail = !!document.querySelector('input[type=email]');
      out.hasButton = !!document.querySelector('button, input[type=submit]');
      return out;
    });
    if (r.overflow) problems.push(`horizontal scroll at ${width}px`);
    if (width === 375) {
      if (!r.hasEmail) problems.push('no email input');
      if (!r.hasButton) problems.push('no submit button');
      if (r.unlabelled.length) problems.push(`inputs without labels: ${r.unlabelled.join(', ')}`);
      if (r.noAlt.length) problems.push(`images without alt: ${r.noAlt.join(', ')}`);
      if (r.lowContrast.length) problems.push(`low contrast: ${r.lowContrast.slice(0, 3).join('; ')}`);
    }
    await page.close();
  }
  if (problems.length) fail(problems.join('\n'));
} finally {
  await browser.close();
}
