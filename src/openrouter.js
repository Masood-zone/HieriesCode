// "Sign in with OpenRouter": the user signs in on openrouter.ai in their own browser, and OpenRouter
// hands this app a key of its own (OAuth with PKCE). The browser comes back to a one-off page on this
// computer; the code it carries is useless without the verifier, which never leaves this process.
import crypto from 'node:crypto';
import http from 'node:http';
import axios from 'axios';

const WAIT_MS = 10 * 60_000; // OpenRouter's codes last this long

const page = (title, text) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>body{font:16px system-ui;background:#fbf9f4;color:#14213d;display:grid;place-items:center;height:100vh;margin:0;text-align:center}</style><main><h1>${title}</h1><p>${text}</p></main></html>`;

/**
 * Start a sign-in. Returns { url (to open in the browser), key (a promise of the new API key), cancel() }.
 * apiBase: OpenRouter's API address, e.g. https://openrouter.ai/api/v1
 */
export async function startSignIn(apiBase, { waitMs = WAIT_MS } = {}) {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const servers = [];
  let settle;
  const key = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  key.catch(() => {}); // the caller may look later
  let used = false;
  const finish = (err, value) => {
    clearTimeout(timer);
    for (const s of servers) s.close();
    if (err) settle.reject(err); else settle.resolve(value);
  };

  const answer = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const reply = (status, title, text) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      res.end(page(title, text));
    };
    if (req.method !== 'GET' || url.pathname !== '/callback') return reply(404, 'Not found', '');
    const code = url.searchParams.get('code');
    if (!code || used) return reply(400, 'Sign-in didn’t finish', 'Go back to HieriesCode and try again.');
    used = true;
    try {
      const r = await axios.post(`${apiBase.replace(/\/+$/, '')}/auth/keys`, { code, code_verifier: verifier, code_challenge_method: 'S256' }, { timeout: 20_000 });
      if (typeof r.data?.key !== 'string' || !r.data.key) throw new Error('OpenRouter sent no key.');
      reply(200, 'You’re signed in', 'You can close this tab and go back to HieriesCode.');
      finish(null, r.data.key);
    } catch (e) {
      reply(502, 'Sign-in didn’t finish', 'Go back to HieriesCode and try again.');
      finish(new Error(`OpenRouter didn't accept the sign-in${e?.response?.status ? ` (${e.response.status})` : ''}. Try again.`));
    }
  };
  const listen = (host, port) => new Promise((resolve, reject) => {
    const s = http.createServer((req, res) => { void answer(req, res); });
    s.once('error', reject);
    s.listen(port, host, () => { servers.push(s); resolve(s.address().port); });
  });
  const port = await listen('127.0.0.1', 0);
  await listen('::1', port).catch(() => {}); // "localhost" can mean either address
  const timer = setTimeout(() => finish(new Error('The sign-in took too long. Try again.')), waitMs);
  timer.unref?.();

  const url = new URL('/auth', apiBase);
  url.search = new URLSearchParams({ callback_url: `http://localhost:${port}/callback`, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
  return { url: url.href, key, cancel: () => finish(new Error('Cancelled.')) };
}
