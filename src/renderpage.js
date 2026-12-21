// render_page: open a page in a real browser at a few widths, take screenshots and report what a
// person would notice: console errors, failed requests, sideways scrolling, and a quick
// accessibility scan (unlabelled inputs, images without alt, unnamed buttons, low contrast).
//
// Playwright is optional: it is used only if it can be loaded (from the project, from h-chat's own
// install or from NODE_PATH). Without it the tool says so and the model reasons from the CSS.
// HIERIES_NO_PLAYWRIGHT=1 forces the fallback.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

export const DEFAULT_WIDTHS = [375, 768, 1280];
export const NOT_AVAILABLE = 'render_page is not available: Playwright is not installed (it is optional; `npm i -D playwright` in the project, then `npx playwright install chromium`, enables it). Reason from the HTML and CSS instead: check the layout at 375, 768 and 1280px widths in your head, and say in your summary that you could not look at it.';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

/** Playwright's module, or null. cwd: the project, whose own node_modules are tried first. */
export async function loadPlaywright(cwd) {
  if (process.env.HIERIES_NO_PLAYWRIGHT) return null;
  for (const from of [path.join(cwd, 'package.json'), import.meta.url]) {
    const req = createRequire(from);
    for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
      try { const m = req(name); if (m?.chromium) return m; } catch { /* not here */ }
    }
  }
  return null;
}

/**
 * Serve `root` on 127.0.0.1 (a random port) so a page's relative links, fetches and modules work.
 * Only files inside root; .env files are refused. Resolves { url(rel), close() }.
 */
export function staticServer(root) {
  const server = http.createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    let full = path.resolve(root, '.' + rel);
    const inside = path.relative(root, full);
    if (inside.startsWith('..') || path.isAbsolute(inside)) { res.writeHead(403).end(); return; }
    const base = path.basename(full).toLowerCase();
    if (base === '.env' || base.startsWith('.env.')) { res.writeHead(403).end(); return; }
    try { if (fs.statSync(full).isDirectory()) full = path.join(full, 'index.html'); } catch { /* 404 below */ }
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream' }).end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: (relPath) => `http://127.0.0.1:${port}/${relPath.split(path.sep).map(encodeURIComponent).join('/')}`,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
      });
    });
  });
}

/** Runs in the page: overflow, unlabelled controls, missing alt, unnamed buttons, low contrast. */
function scanPage() {
  const lum = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(',').map(Number);
    if (a < 0.5) return null;
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const l = lum(getComputedStyle(e).backgroundColor); if (l != null) return l; } return 1; };
  const short = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/)[0] : ''}`;
  const out = { overflow: 0, wide: [], unlabelled: [], noAlt: [], unnamed: [], lowContrast: [] };
  const vw = document.documentElement.clientWidth;
  out.overflow = Math.max(0, document.documentElement.scrollWidth - vw);
  if (out.overflow > 1) {
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && r.width > 0 && out.wide.length < 3) out.wide.push(`${short(el)} (right edge ${Math.round(r.right)}px)`);
    }
  }
  for (const i of document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea')) {
    const ok = (i.id && document.querySelector(`label[for="${CSS.escape(i.id)}"]`)) || i.closest('label') || i.getAttribute('aria-label') || i.getAttribute('aria-labelledby') || i.getAttribute('title');
    if (!ok) out.unlabelled.push(short(i));
  }
  for (const img of document.querySelectorAll('img')) if (!img.hasAttribute('alt')) out.noAlt.push(img.getAttribute('src') || short(img));
  for (const b of document.querySelectorAll('button, [role=button], a[href]')) {
    if (!b.textContent.trim() && !b.getAttribute('aria-label') && !b.getAttribute('title') && !b.querySelector('img[alt]:not([alt=""]), svg title')) out.unnamed.push(short(b));
  }
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,li,label,button,a,span,td,th,small,strong,em')) {
    if (out.lowContrast.length >= 5) break;
    if (!el.offsetParent || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const s = getComputedStyle(el);
    const fg = lum(s.color);
    if (fg == null) continue;
    const bg = bgOf(el);
    const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    const large = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) out.lowContrast.push(`${short(el)} "${el.textContent.trim().slice(0, 24)}" ${ratio.toFixed(1)}:1`);
  }
  return out;
}

/**
 * Render target (a URL, or a file path inside cwd) at each width. Returns
 * { available: false } without Playwright, else { available: true, shots: [{ width, path, findings }],
 * consoleErrors, failedRequests, url }.
 */
export async function renderPage({ cwd, target, widths = DEFAULT_WIDTHS, fullPage = false, outDir, signal }) {
  const pw = await loadPlaywright(cwd);
  if (!pw) return { available: false };
  let server = null, url = String(target);
  if (!/^https?:\/\//i.test(url)) {
    const full = path.resolve(cwd, url.replace(/^file:\/\//i, ''));
    server = await staticServer(cwd);
    url = server.url(path.relative(cwd, full));
  }
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = `render-${Date.now().toString(36)}`;
  const consoleErrors = new Set(), failedRequests = new Set();
  let browser;
  try {
    browser = await pw.chromium.launch(process.env.HIERIES_CHROMIUM_PATH ? { executablePath: process.env.HIERIES_CHROMIUM_PATH } : {});
    const onAbort = () => browser?.close().catch(() => {});
    signal?.addEventListener('abort', onAbort, { once: true });
    const shots = [];
    for (const width of widths) {
      if (signal?.aborted) break;
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.add(m.text().slice(0, 300)); });
      page.on('pageerror', (e) => consoleErrors.add(String(e.message ?? e).slice(0, 300)));
      page.on('requestfailed', (r) => failedRequests.add(`${r.url()} (${r.failure()?.errorText ?? 'failed'})`));
      page.on('response', (r) => { if (r.status() >= 400) failedRequests.add(`${r.url()} (HTTP ${r.status()})`); });
      await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
      await page.waitForTimeout(150); // let fonts and late layout settle
      const findings = await page.evaluate(scanPage);
      const file = path.join(outDir, `${stamp}-${width}.png`);
      await page.screenshot({ path: file, fullPage: !!fullPage });
      shots.push({ width, path: file, findings });
      await page.close();
    }
    signal?.removeEventListener('abort', onAbort);
    return { available: true, url, shots, consoleErrors: [...consoleErrors], failedRequests: [...failedRequests] };
  } finally {
    await browser?.close().catch(() => {});
    await server?.close();
  }
}

/** The text the model gets: one block per width, then console errors and failed requests. */
export function reportText(r, target) {
  const rows = [`Rendered ${target} at ${r.shots.map((s) => `${s.width}px`).join(', ')}.`];
  for (const s of r.shots) {
    const f = s.findings, issues = [];
    if (f.overflow > 1) issues.push(`horizontal scroll: page is ${f.overflow}px wider than the viewport${f.wide.length ? ` (${f.wide.join('; ')})` : ''}`);
    if (f.unlabelled.length) issues.push(`inputs without a label: ${f.unlabelled.join(', ')}`);
    if (f.noAlt.length) issues.push(`images without alt: ${f.noAlt.join(', ')}`);
    if (f.unnamed.length) issues.push(`buttons/links without a name: ${f.unnamed.slice(0, 5).join(', ')}`);
    if (f.lowContrast.length) issues.push(`low contrast: ${f.lowContrast.join('; ')}`);
    rows.push(`${s.width}px: ${issues.length ? '\n  - ' + issues.join('\n  - ') : 'no automatic findings'}`);
  }
  rows.push(r.consoleErrors.length ? `Console errors:\n  - ${r.consoleErrors.slice(0, 8).join('\n  - ')}` : 'Console errors: none');
  if (r.failedRequests.length) rows.push(`Failed requests:\n  - ${r.failedRequests.slice(0, 8).join('\n  - ')}`);
  rows.push('Automatic checks miss most visual problems: look at the screenshots for alignment, spacing, hierarchy, wrapping and anything cramped or orphaned.');
  return rows.join('\n');
}
