// The HieriesCode web server: `h-chat web` serves the web app and drives the same agent the
// terminal uses. It runs on the user's own machine because the agent reads files and runs
// commands there, so it only listens on 127.0.0.1 and every API call needs a per-run token.
//
//   browser (web/dist) ──HTTP + Server-Sent Events──▶ this server ──▶ agent.js, session.js… (unchanged)
//
// Security, all of it on every request:
//   - bound to 127.0.0.1 only;
//   - Host must be 127.0.0.1:<port> or localhost:<port> (blocks DNS rebinding);
//   - Origin, when sent, must be this server (blocks cross-site requests);
//   - /api/* needs the token in the x-hieries-token header (the opened URL carries it once, in the
//     #fragment, which browsers never send to a server);
//   - request bodies must be JSON and are never logged; no response contains an API key, only
//     maskKey() output.
// startServer() never calls process.exit, so another process (the desktop shell) can host it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadSettings, saveUserSetting, addUserSettingItem } from './config.js';
import { createSession, startSession, resumeInto, expandSlash, prepareInput, setModel, setPermissionMode } from './session.js';
import { runTurn, abandonTurn, avgTtftMs, avgTokensPerSec, fixDanglingToolCalls } from './agent.js';
import { compactHistory, currentTokens, estimateTokens, FALLBACK_CONTEXT_WINDOW, DEFAULT_COMPACT_THRESHOLD } from './compact.js';
import { listTurns, undoFrom, conflictsFrom, checkpoints } from './checkpoint.js';
import { askAside } from './btw.js';
import { checkForUpdate, installedState, performUpdate } from './update.js';
import { HOME, USER_SETTINGS, projectDir } from './config.js';
import { HOOK_EVENTS } from './hooks.js';
import { listSessions, loadSession, findSession, listProjects, saveSession, renameSession, deleteSession } from './sessions.js';
import { getProviders, pinnedContextWindow } from './providers.js';
import { needsConsent, setOnlineGate } from './online.js';
import { findLocal } from './localmodels.js';
import { startSignIn } from './openrouter.js';
import { eraseRecorded } from './erase.js';
import { verifyKey, modelsFor, effortFields, requestsLastMinute, isAbort } from './api.js';
import { supportsVision, IMAGES_DIR, imageMime, MAX_ATTACHMENT_BYTES } from './attachments.js';
import { visionTarget } from './vision.js';
import { inspectFile, attachmentBlock, nativePdf, uploadDir, UPLOADS_DIR, fmtBytes } from './files.js';
import { fileKeyStore, maskKey, loginTarget, EXTRA_LOGINS } from './auth.js';
import { fileSuggestions } from './suggest.js';
import { MODES } from './permissions.js';
import { listAgents, stopAgent, DEFAULTS as FORCE_DEFAULTS } from './forces.js';
import { loadAgentTypes, agentDirs } from './agents.js';
import { loadSkills, writeSkillFile, isEditableScope } from './skills.js';
import * as manage from './manage.js';
import { loadMcpConfigs, stopMcp } from './mcp.js';
import { parseFrontmatter, loadCustomCommands } from './commands.js';
import { queueState, onQueueChange } from './ratelimit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DIST = path.join(here, '..', 'web', 'dist');
export const TOKEN_HEADER = 'x-hieries-token';
const MAX_BODY = 40 * 1024 * 1024; // a prompt may carry pasted images
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_DROPPED_FILE = 2 * 1024 * 1024;
/** One uploaded file may be this big ("maxUploadBytes" in settings changes it). */
export const DEFAULT_MAX_UPLOAD = 8 * 1024 ** 3; // 8 GB
const IMAGE_MIME = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
const REPLAY_DEFAULT = 2000; // events kept per session so a reconnecting page can catch up
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const PAGE_CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; " +
  "font-src 'self' data:; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const newToken = () => crypto.randomBytes(32).toString('base64url');

function sameToken(given, token) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given), b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Start the server. opts: { host = '127.0.0.1', port = 0 (any free port), cwd, token (random if
 * omitted), settings (default: the settings files for cwd), distDir (the built web app),
 * origins: [] extra allowed origins (the Vite dev server), log(message),
 * onActivity(sessions): called after a reply starts or ends and when a question opens or closes,
 * with every open session as { id, title, cwd, running, waiting, outcome } (the desktop tray),
 * updates (true): offer and run self-updates; false when the host updates the app itself,
 * keyStore: { load(), save(env, key), remove(env) } (may be async) where API keys are kept,
 * appendSystemPrompt: what the host wants every session to know,
 * consent: { get(), set(yes) } (set may be async): ask before messages go to an online provider,
 * eraseData(left): called after DELETE /api/data removed conversations, attachments and saved keys; without it that route is off,
 * listOwnFolder (true): show cwd among the projects even without saved sessions }.
 * Resolves to { port, token, url, close(), stopTurn(id) }; url opens the app with the token.
 */
export async function startServer(opts = {}) {
  const host = opts.host ?? '127.0.0.1';
  if (host !== '127.0.0.1') throw new Error('The HieriesCode server only listens on 127.0.0.1.');
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const token = opts.token ?? newToken();
  const distDir = opts.distDir ?? DEFAULT_DIST;
  const log = opts.log ?? (() => {});
  const settings = (dir = cwd) => opts.settings ?? loadSettings(dir);
  const REPLAY = Number(opts.replay) > 0 ? Number(opts.replay) : REPLAY_DEFAULT; // tests shrink it to exercise the resync path
  const extraOrigins = new Set(opts.origins ?? []);
  const keyStore = opts.keyStore ?? fileKeyStore;
  // opts.consent { get(), set(yes) }: the host asks before anything goes to an online provider (online.js).
  if (opts.consent) setOnlineGate(() => !!opts.consent.get());
  let signIn = null; // the OpenRouter sign-in under way, or how the last one ended

  /** id → { session, seq, events[], clients:Set, pending:Map, controller, running, queue } */
  const open = new Map();
  /** Uploaded files waiting to be sent with a message: id → { id, name, path, kind, mime, size, info, text, textPath, note, pages }. */
  const uploads = new Map();
  let port = 0;

  // ── Updates ───────────────────────────────────────────────────────────────
  // The code this process loaded is the version it keeps reporting, even after an update replaced the
  // files on disk; the page compares it with what it expects to know whether a restart is still due.
  const installRoot = opts.installDir ?? path.join(here, '..');
  const runningVersion = installedState(installRoot).version ?? null;
  let restartPending = false;
  let restartTimer = null;
  const turnsRunning = () => [...open.values()].some((e) => e.running || e.busy);
  /** After an update: restart the worker (via opts.onRestart, i.e. the supervisor) once no reply is running. */
  function scheduleRestart() {
    if (!opts.onRestart || restartPending) return;
    restartPending = true;
    const tick = () => {
      if (turnsRunning()) { restartTimer = setTimeout(tick, 1000); restartTimer.unref?.(); return; }
      restartTimer = null;
      // Let the response that announced the update reach the page first.
      setTimeout(() => { Promise.resolve(opts.onRestart()).catch((e) => log(`restart failed: ${e?.message ?? e}`)); }, 300).unref?.();
    };
    restartTimer = setTimeout(tick, 200);
    restartTimer.unref?.();
  }
  const updateInfo = () => ({ running: runningVersion, version: installedState(installRoot).version ?? null, restartPending, restartable: typeof opts.onRestart === 'function' });

  // While a reply runs, tell the page how the shared request queue looks (at most once a second).
  const rateTimers = new Map();
  const stopRateWatch = onQueueChange(() => {
    for (const e of open.values()) {
      if (!e.running || rateTimers.has(e.id)) continue;
      const t = setTimeout(() => { rateTimers.delete(e.id); if (open.has(e.id)) emitTo(e, { type: 'rate', ...rateEvent(e.session) }); }, 1000);
      t.unref?.();
      rateTimers.set(e.id, t);
    }
  });

  const allowedHosts = () => new Set([...LOOPBACK].map((h) => `${h}:${port}`));
  const allowedOrigins = () => new Set([...[...LOOPBACK].map((h) => `http://${h}:${port}`), ...extraOrigins]);

  // ── Activity (for a host that shows it outside the page) ──────────────────
  let activityTimer = null;
  const WAITING = { permission_request: 'approval', plan_request: 'plan', question_request: 'question' };
  /** Report soon, once: an entry's state settles just after the event that announces it. */
  function activity() {
    if (!opts.onActivity || activityTimer) return;
    activityTimer = setTimeout(() => {
      activityTimer = null;
      const list = [...open.values()].map((e) => ({
        id: e.id, title: sessionTitle(e.session), cwd: e.session.cwd, running: e.running,
        waiting: WAITING[[...e.pending.values()][0]?.request.type] ?? null, outcome: e.outcome ?? null,
      }));
      try { opts.onActivity(list); } catch (e) { log(`activity: ${e?.message ?? e}`); }
    }, 0);
  }

  // ── Sessions ──────────────────────────────────────────────────────────────
  function emitTo(entry, event) {
    if (ACTIVITY_EVENTS.has(event?.type)) activity();
    const e = { ...plain(event), seq: ++entry.seq, at: Date.now() };
    let data;
    try { data = JSON.stringify(e); } catch { data = JSON.stringify({ type: 'notice', level: 'warn', text: `Could not send a ${event?.type} event`, seq: e.seq }); }
    entry.events.push({ seq: e.seq, data });
    if (entry.events.length > REPLAY) entry.events.splice(0, entry.events.length - REPLAY);
    for (const res of entry.clients) res.write(`id: ${e.seq}\ndata: ${data}\n\n`);
  }

  function summary(entry) {
    const s = entry.session;
    const p = s.provider;
    return {
      id: entry.id, cwd: s.cwd, cwdShort: shortPath(s.cwd), folder: path.basename(s.cwd), branch: gitBranch(s.cwd),
      empty: isEmptyFolder(s.cwd),
      title: sessionTitle(s),
      model: s.modelSpec, mode: s.permissions.mode, running: entry.running,
      effort: s.effort ?? null, thinking: !!s.thinking, autoThinking: s.autoThinking !== false,
      effortLevels: effortLevelsFor(s.provider, s.model),
      provider: p ? { id: p.id, name: p.name, available: !!p.available } : null,
      needsConsent: !!p?.available && needsConsent(p, s.model),
      pending: [...entry.pending.values()].map((x) => x.request),
      todos: s.todos ?? [],
      agents: listAgents(s),
      busy: entry.busy ?? null,
      usage: usageOf(s),
    };
  }

  /** A project folder from the page: it must exist and be a folder. Default: the folder h-chat web started in. */
  function folder(dir) {
    if (dir == null || dir === '') return cwd;
    const raw = String(dir).trim().replace(/^~(?=$|[\\/])/, os.homedir());
    const full = path.resolve(cwd, raw);
    let st;
    try { st = fs.statSync(full); } catch { throw new HttpError(400, `${raw} doesn't exist.`); }
    if (!st.isDirectory()) throw new HttpError(400, `${raw} isn't a folder.`);
    return full;
  }

  async function openSession({ resume, model, mode, dir } = {}) {
    let where = folder(dir);
    let saved = null;
    if (resume) {
      const found = findSession(String(resume), where);
      if (found.error) throw new HttpError(404, found.error);
      const already = open.get(found.id);
      if (already) return already;
      where = path.resolve(found.cwd);
      saved = loadSession(found.cwd, found.id);
    }
    const session = createSession({ cwd: where, settings: settings(where), model, permissions: { mode }, appendSystemPrompt: opts.appendSystemPrompt });
    if (saved) resumeInto(session, saved);
    const entry = { id: session.id, session, seq: 0, events: [], clients: new Set(), pending: new Map(), controller: null, running: false, turn: null };
    open.set(entry.id, entry);
    if (saved) for (const e of replayEvents(saved.messages ?? [], saved.agents ?? [])) emitTo(entry, e);
    for (const w of await startSession(session)) emitTo(entry, { type: 'notice', level: 'warn', text: w });
    return entry;
  }

  const entryFor = (id) => {
    const e = open.get(String(id ?? ''));
    if (!e) throw new HttpError(404, 'No open session with that id.');
    return e;
  };

  /** Ask the page and wait for /answer. Stopping the turn answers "no". */
  function requester(entry, signal) {
    return (request) => new Promise((resolve) => {
      const closed = () => (request.type === 'question_request' ? { cancelled: true } : { choice: 'no' });
      if (signal.aborted) { resolve(closed()); return; }
      const done = (answer) => {
        if (!entry.pending.has(request.id)) return;
        entry.pending.delete(request.id);
        signal.removeEventListener('abort', onAbort);
        emitTo(entry, { type: 'request_closed', id: request.id, choice: answer.choice, ...(answer.cancelled ? { cancelled: true } : {}) });
        resolve(answer);
      };
      const onAbort = () => done(closed());
      signal.addEventListener('abort', onAbort, { once: true });
      entry.pending.set(request.id, { request, done });
      emitTo(entry, request);
    });
  }

  /** Pasted images are saved under ~/.hierieschat/images (the agent reads them from disk); dropped files become <file> blocks. */
  function attachments(session, body) {
    const images = [];
    const blocks = [];
    const notes = [];
    for (const img of Array.isArray(body?.images) ? body.images.slice(0, 20) : []) {
      const ext = IMAGE_MIME[String(img?.mime)];
      if (!ext) throw new HttpError(400, `Images must be PNG, JPEG, GIF or WebP (${String(img?.name ?? 'image')}).`);
      const buf = Buffer.from(String(img?.data ?? ''), 'base64');
      if (!buf.length) throw new HttpError(400, 'An image was empty.');
      if (buf.length > MAX_IMAGE) throw new HttpError(413, `${String(img?.name ?? 'An image')} is over 20 MB.`);
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      const file = path.join(IMAGES_DIR, `web-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`);
      fs.writeFileSync(file, buf);
      images.push({ path: file, mime: String(img.mime) });
      notes.push(`Attached image ${String(img?.name ?? path.basename(file)).slice(0, 80)}`);
    }
    for (const f of Array.isArray(body?.files) ? body.files.slice(0, 20) : []) {
      const name = path.basename(String(f?.name ?? 'file')).slice(0, 120) || 'file';
      const text = String(f?.text ?? '');
      if (Buffer.byteLength(text) > MAX_DROPPED_FILE) throw new HttpError(413, `${name} is over 2 MB; attach it with @ from the project instead.`);
      blocks.push(`<file path="${name.replace(/"/g, "'")}" source="dropped by the user">\n${text}\n</file>`);
      notes.push(`Attached ${name}`);
    }
    const documents = [];
    const ids = Array.isArray(body?.uploads) ? body.uploads.slice(0, 50).map(String) : [];
    let total = 0;
    for (const id of ids) {
      const rec = uploads.get(id);
      if (!rec) throw new HttpError(400, 'An attached file is no longer available. Attach it again.');
      total += rec.size;
      if (total > MAX_ATTACHMENT_BYTES) throw new HttpError(413, `The attachments add up to more than ${fmtBytes(MAX_ATTACHMENT_BYTES)}.`);
      if (rec.kind === 'image' && imageMime(rec.name)) {
        images.push({ path: rec.path, mime: imageMime(rec.name) });
        notes.push(`Attached image ${rec.name}`);
      } else {
        blocks.push(attachmentBlock(rec, { provider: session.provider }));
        if (nativePdf(session.provider, rec)) documents.push({ path: rec.path, mime: 'application/pdf', textPath: rec.textPath });
        notes.push(`Attached ${rec.name}${rec.info ? ` (${rec.info})` : ''}`);
      }
      // The model may page through long extracted text with read_file.
      if (!session.readRoots.includes(UPLOADS_DIR)) session.readRoots = [...session.readRoots, UPLOADS_DIR];
    }
    for (const id of ids) { const rec = uploads.get(id); if (rec) rec.text = null; } // the text now lives in the message
    if (images.length && !supportsVision(session.provider, session.model)) {
      const describer = visionTarget(session);
      notes.push(describer
        ? `${session.model} can't read images: ${describer.spec ?? describer.model} will describe ${images.length === 1 ? 'it' : 'them'} in text for it.`
        : `${session.model} can't read images: it is only told that ${images.length === 1 ? 'an image was' : `${images.length} images were`} attached. Set "visionModel" to have a vision model describe them.`);
    }
    return { images, blocks, notes, documents };
  }

  /**
   * POST /api/uploads: the raw file as the body (Content-Type application/octet-stream, its name in
   * X-File-Name, URI-encoded). A plain HTML form can send neither, so another site can't post here.
   * The file is saved under ~/.hierieschat/uploads/<id>/, read, and described in the reply.
   */
  async function upload(req, res) {
    if (!/^application\/octet-stream\b/i.test(String(req.headers['content-type'] ?? ''))) throw new HttpError(415, 'Send the file as application/octet-stream.');
    let name;
    try { name = decodeURIComponent(String(req.headers['x-file-name'] ?? '')); } catch { throw new HttpError(400, 'Bad X-File-Name header.'); }
    name = path.basename(name).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim().slice(0, 120);
    if (!name || name === '.' || name === '..') throw new HttpError(400, 'Name the file in the X-File-Name header.');
    const limit = Number(settings().maxUploadBytes) > 0 ? Number(settings().maxUploadBytes) : DEFAULT_MAX_UPLOAD;
    const declared = Number(req.headers['content-length']);
    if (declared > limit) throw new HttpError(413, `${name} is ${fmtBytes(declared)}; files can be up to ${fmtBytes(limit)}.`);
    const id = crypto.randomBytes(9).toString('hex');
    const dir = uploadDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    const out = fs.createWriteStream(file);
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw new HttpError(413, `${name} is over ${fmtBytes(limit)}.`);
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      }
      await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    } catch (e) {
      out.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    if (!size) { fs.rmSync(dir, { recursive: true, force: true }); throw new HttpError(400, `${name} is empty.`); }
    const rec = { id, name, path: file, ...(await inspectFile(file, name)) };
    uploads.set(id, rec);
    return send(res, 201, { id, name, size: rec.size, mime: rec.mime, kind: rec.kind, info: rec.info, note: rec.note, pages: rec.pages ?? null });
  }

  const mustHaveConsent = (s) => {
    if (needsConsent(s.provider, s.model)) throw new HttpError(403, `Agree to send your messages to ${s.provider.name} first, or choose a model on this computer.`);
  };

  function startTurn(entry, text, body = {}) {
    const { session } = entry;
    if (!session.provider?.available) {
      throw new HttpError(400, `${session.provider?.name ?? 'The provider'} has no API key. Add one in Settings${opts.keyStore ? '' : ', or run "h-chat login"'}.`);
    }
    mustHaveConsent(session);
    const raw = String(text ?? '');
    const att = attachments(session, body);
    const expanded = expandSlash(session, raw);
    const prepared = prepareInput(session, expanded?.text ?? raw);
    const content = att.blocks.length ? `${prepared.content}\n\n${att.blocks.join('\n\n')}` : prepared.content;
    const input = att.images.length || att.documents.length
      ? { text: content, ...(att.images.length ? { images: att.images } : {}), ...(att.documents.length ? { documents: att.documents } : {}) }
      : content;
    const notes = [...prepared.notes, ...att.notes];
    const controller = new AbortController();
    entry.controller = controller;
    entry.running = true;
    entry.outcome = null;
    emitTo(entry, { type: 'turn_start', text: raw, notes, expanded: expanded?.kind ?? null });
    const io = { emit: (e) => { if (entry.controller === controller) emitTo(entry, e); }, request: requester(entry, controller.signal) };
    const turn = runTurn(session, input, io, controller.signal);
    entry.turn = turn;
    turn.then(
      (stats) => { if (entry.controller !== controller) return; entry.outcome = controller.signal.aborted ? 'stopped' : 'done'; emitTo(entry, { type: 'turn_end', stats: turnStats(stats) }); },
      (err) => { if (entry.controller !== controller) return; entry.outcome = controller.signal.aborted ? 'stopped' : 'error'; emitTo(entry, { type: 'turn_error', message: String(err?.message ?? err).slice(0, 800) }); },
    ).finally(() => {
      if (entry.controller !== controller) return; // abandoned: a newer state owns the entry
      entry.controller = null;
      entry.running = false;
      entry.turn = null;
    });
  }

  function interrupt(entry, force) {
    if (!entry.running) return false;
    entry.controller?.abort();
    if (force) {
      // The stop wasn't honoured: leave that turn behind, as the terminal does on a second Esc.
      entry.controller = null;
      entry.running = false;
      entry.turn = null;
      entry.outcome = 'stopped';
      abandonTurn(entry.session);
      emitTo(entry, { type: 'turn_end', stats: { interrupted: true, abandoned: true } });
    }
    return true;
  }

  /** Ask a side question (/btw): streamed as btw_* events, never added to the conversation. */
  function aside(entry, question) {
    entry.aside?.abort();
    const ctl = new AbortController();
    entry.aside = ctl;
    const id = `btw_${Date.now().toString(36)}`;
    emitTo(entry, { type: 'btw_start', id, question });
    askAside(entry.session, question, { signal: ctl.signal, onText: (text) => emitTo(entry, { type: 'btw_delta', id, text }) })
      .then(() => emitTo(entry, { type: 'btw_end', id }))
      .catch((e) => emitTo(entry, { type: 'btw_end', id, error: isAbort(e) ? null : String(e?.message ?? e).slice(0, 400), stopped: isAbort(e) }))
      .finally(() => { if (entry.aside === ctl) entry.aside = null; });
    return id;
  }

  /** Summarise older messages now (the Session panel's "Compact now"). */
  async function compactNow(entry, instructions) {
    if (entry.running || entry.busy) throw new HttpError(409, 'Wait for the reply to finish first.');
    if (entry.session.messages.length < 3) throw new HttpError(400, 'Nothing to compact yet.');
    mustHaveConsent(entry.session);
    entry.busy = 'compacting';
    emitTo(entry, { type: 'busy', what: 'compacting' });
    try {
      const r = await compactHistory(entry.session, { instructions, emit: (e) => emitTo(entry, e) });
      try { entry.session.persist?.(); } catch { /* ignore */ }
      return r;
    } catch (e) {
      throw new HttpError(502, `Could not compact: ${String(e?.message ?? e).slice(0, 300)}`);
    } finally {
      entry.busy = null;
      emitTo(entry, { type: 'busy', what: null });
    }
  }

  /** Turns whose file changes can be undone, newest first, with line counts and outside changes. */
  function turnsOf(entry) {
    const s = entry.session;
    const raw = checkpoints(s).turns;
    return listTurns(s).map((t) => {
      const full = raw.find((x) => x.id === t.id);
      let added = 0, removed = 0;
      for (const [file, e] of full?.files ?? []) {
        if (e.tooBig) continue;
        const d = lineDelta(e.before ? e.before.toString('utf8') : '', readText(file));
        added += d.added; removed += d.removed;
      }
      const conflicts = conflictsFrom(s, t.id).filter((f) => full?.files.has(f)).map((f) => path.relative(s.cwd, f) || f);
      return { ...t, added, removed, conflicts };
    });
  }

  /** Re-read skills from disk for every open session (after a skill is created, edited or deleted). */
  function refreshSkills() {
    for (const e of open.values()) e.session.skills = loadSkills(e.session.cwd, e.session.settings);
  }

  /** After a command, MCP server or hook changes on disk: every open session picks it up (idle ones restart their MCP servers). */
  function refreshManaged() {
    for (const e of open.values()) {
      const s = e.session;
      s.commands = loadCustomCommands(s.cwd, s.settings);
      s.settings = { ...s.settings, hooks: settings(s.cwd).hooks };
      s.settings = { ...s.settings, mcp: settings(s.cwd).mcp };
      s.mcp = loadMcpConfigs(s.cwd, s.settings);
      if (!e.running) stopMcp(s); // reconnect with the new list on next use
    }
  }

  /** Rebuild every open session's providers after a key changes, keeping its model. */
  function refreshProviders() {
    for (const entry of open.values()) {
      const s = entry.session;
      if (entry.running) continue;
      s.providers = getProviders(s.settings);
      try { setModel(s, s.modelSpec); } catch { /* keep what it had */ }
    }
  }

  // ── Providers and keys ────────────────────────────────────────────────────
  function providerList() {
    const saved = keyStore.load();
    const rows = [...Object.values(getProviders(settings())), ...Object.values(EXTRA_LOGINS)];
    return rows.map((p) => {
      const key = p.keyEnv ? process.env[p.keyEnv] : null;
      return {
        id: p.id, name: p.name, local: !!p.local, needsKey: !!p.keyEnv && !p.local, site: p.site ?? null,
        hasKey: !!key, maskedKey: key ? maskKey(key) : null, saved: !!(p.keyEnv && saved[p.keyEnv]),
        fromEnvironment: !!(key && p.keyEnv && saved[p.keyEnv] !== key),
        search: !!EXTRA_LOGINS[p.id],
      };
    });
  }

  async function putKey(id, key) {
    const target = loginTarget(id, getProviders(settings()));
    if (!target || target.id !== String(id).toLowerCase()) throw new HttpError(404, `Can't add a key for "${id}".`);
    key = String(key ?? '').trim();
    if (!key) throw new HttpError(400, 'An API key is required.');
    if (key.length > 4096 || /\s/.test(key)) throw new HttpError(400, "That doesn't look like an API key.");
    if (!EXTRA_LOGINS[target.id]) {
      try { await verifyKey(target, key); } catch (e) {
        const status = e?.response?.status;
        if (status === 401 || status === 403) throw new HttpError(400, `${target.name} refused that key (${status}). Check it and try again.`);
        throw new HttpError(502, `Could not check the key with ${target.name}: ${String(e?.message ?? e).replaceAll(key, maskKey(key))}`);
      }
    }
    await keyStore.save(target.keyEnv, key);
    process.env[target.keyEnv] = key;
    refreshProviders();
    return { id: target.id, name: target.name, hasKey: true, maskedKey: maskKey(key), saved: true };
  }

  async function deleteKey(id) {
    const target = loginTarget(id, getProviders(settings()));
    if (!target) throw new HttpError(404, `Unknown provider "${id}".`);
    const saved = keyStore.load()[target.keyEnv];
    const removed = await keyStore.remove(target.keyEnv);
    if (saved && process.env[target.keyEnv] === saved) delete process.env[target.keyEnv];
    refreshProviders();
    const left = process.env[target.keyEnv];
    return { id: target.id, removed: removed.length > 0, hasKey: !!left, maskedKey: left ? maskKey(left) : null };
  }

  // ── Routes ────────────────────────────────────────────────────────────────
  async function api(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // drop "api"
    const m = req.method;
    // An upload streams its raw bytes: it is read before (instead of) the JSON body.
    if (m === 'POST' && parts[0] === 'uploads' && parts.length === 1) return upload(req, res);
    if (m === 'DELETE' && parts[0] === 'uploads' && parts.length === 2) {
      const rec = uploads.get(parts[1]);
      if (rec) { uploads.delete(parts[1]); fs.rmSync(path.dirname(rec.path), { recursive: true, force: true }); }
      return send(res, 200, { ok: true });
    }
    const body = m === 'POST' || m === 'PUT' ? await readJson(req) : null;

    if (m === 'GET' && parts[0] === 'health') return send(res, 200, { ok: true, cwd, version: runningVersion });

    // Screenshots render_page saved (only those files, by name), for the thumbnails in a tool row.
    if (m === 'GET' && parts[0] === 'screenshots' && parts.length === 2) {
      if (!/^render-[a-z0-9]+-\d{3,4}\.png$/.test(parts[1])) throw new HttpError(404, 'Not found.');
      let data;
      try { data = fs.readFileSync(path.join(IMAGES_DIR, parts[1])); } catch { throw new HttpError(404, 'Not found.'); }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400', 'Content-Length': data.length });
      return res.end(data);
    }

    if (m === 'GET' && parts[0] === 'events' && parts.length === 1) {
      return events(req, res, entryFor(url.searchParams.get('session')));
    }

    if (parts[0] === 'sessions') {
      if (parts.length === 1 && m === 'GET') {
        const dir = folder(url.searchParams.get('cwd'));
        return send(res, 200, {
          cwd: dir,
          open: [...open.values()].filter((e) => e.session.cwd === dir).map(summary),
          saved: listSessions(dir).map(({ file, ...s }) => s),
        });
      }
      if (parts.length === 1 && m === 'POST') {
        const mode = body?.mode == null ? undefined : String(body.mode);
        if (mode && !MODES.includes(mode)) throw new HttpError(400, `Unknown mode "${mode}".`);
        let entry;
        try { entry = await openSession({ resume: body?.resume, model: body?.model ? String(body.model) : undefined, mode, dir: body?.cwd }); }
        catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, e.message); }
        return send(res, 201, summary(entry));
      }
      // Rename and delete work on saved sessions too, so they look the session up by folder as well.
      if (parts.length === 3 && parts[2] === 'rename' && m === 'POST') {
        const title = String(body?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!title) throw new HttpError(400, 'Give the session a name.');
        const live = open.get(parts[1]);
        if (live) {
          live.session.customTitle = title;
          try { saveSession(live.session); } catch { /* the new name still applies here */ }
          emitTo(live, { type: 'title', title });
          return send(res, 200, { ok: true, title });
        }
        try { renameSession(folder(body?.cwd), parts[1], title); }
        catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(404, 'No saved session with that ID.'); }
        return send(res, 200, { ok: true, title });
      }
      if (parts.length === 2 && m === 'DELETE') {
        const live = open.get(parts[1]);
        if (live?.running) throw new HttpError(409, 'Stop the reply before deleting this session.');
        const dir = live ? live.session.cwd : folder(url.searchParams.get('cwd'));
        if (live) {
          interrupt(live, true);
          for (const c of live.clients) c.end();
          open.delete(live.id);
          activity();
        }
        // Files uploaded for this conversation go with it.
        let messages = live?.session.messages ?? [];
        if (!live) { try { messages = loadSession(dir, parts[1]).messages ?? []; } catch { /* not saved, or a bad ID (refused below) */ } }
        removeUploads(messages);
        let gone;
        try { gone = deleteSession(dir, parts[1]); } catch { throw new HttpError(400, 'Bad session ID.'); }
        if (!gone && !live) throw new HttpError(404, 'No saved session with that ID.');
        return send(res, 200, { ok: true });
      }
      const entry = entryFor(parts[1]);
      const action = parts[2];
      if (!action && m === 'GET') return send(res, 200, summary(entry));
      if (action === 'prompt' && m === 'POST') {
        if (entry.busy) throw new HttpError(409, 'Compacting the conversation; send again in a moment.');
        if (entry.running) throw new HttpError(409, 'A reply is still running. Stop it first, or wait for it to finish.');
        const text = String(body?.text ?? '');
        if (!text.trim()) throw new HttpError(400, 'The message is empty.');
        startTurn(entry, text, body);
        return send(res, 202, { ok: true });
      }
      if (action === 'answer' && m === 'POST') {
        const p = entry.pending.get(String(body?.id ?? ''));
        if (!p) throw new HttpError(404, 'That question was already answered or has expired.');
        if (p.request.type === 'question_request') {
          if (body?.cancelled === true) { p.done({ cancelled: true }); return send(res, 200, { ok: true }); }
          const qs = p.request.questions;
          if (!Array.isArray(body?.answers) || body.answers.length !== qs.length) throw new HttpError(400, `Send "answers" with one entry per question (${qs.length}), or { cancelled: true }.`);
          const answers = body.answers.map((a, i) => {
            const labels = new Set(qs[i].options.map((o) => o.label));
            const selected = (Array.isArray(a?.selected) ? a.selected : []).map(String);
            const other = typeof a?.other === 'string' && a.other.trim() ? a.other.trim().slice(0, 4000) : null;
            if (selected.some((x) => !labels.has(x))) throw new HttpError(400, `Unknown option in answer ${i + 1}.`);
            if (!qs[i].multiSelect && selected.length + (other ? 1 : 0) > 1) throw new HttpError(400, `Question ${i + 1} takes one answer.`);
            if (!selected.length && !other) throw new HttpError(400, `Question ${i + 1} has no answer.`);
            return { selected, other };
          });
          p.done({ answers });
          return send(res, 200, { ok: true });
        }
        const choice = String(body?.choice ?? '');
        if (!p.request.options.some((o) => o.id === choice)) throw new HttpError(400, `Unknown choice "${choice}".`);
        p.done({ choice, feedback: String(body?.feedback ?? '').slice(0, 4000) });
        return send(res, 200, { ok: true });
      }
      if (action === 'interrupt' && m === 'POST') return send(res, 200, { ok: true, stopped: interrupt(entry, !!body?.force) });
      if (action === 'agents' && !parts[3] && m === 'GET') return send(res, 200, { agents: listAgents(entry.session) });
      if (action === 'agents' && parts[3] && parts[4] === 'stop' && m === 'POST') {
        const ok = stopAgent(entry.session, decodeURIComponent(parts[3]));
        if (!ok) throw new HttpError(404, 'That agent is not running.');
        return send(res, 200, { ok: true });
      }
      if (action === 'mode' && m === 'POST') {
        try { const mode = setPermissionMode(entry.session, String(body?.mode ?? '')); emitTo(entry, { type: 'mode', mode }); }
        catch (e) { throw new HttpError(400, e.message); }
        return send(res, 200, summary(entry));
      }
      if (action === 'settings' && m === 'POST') {
        const s = entry.session;
        if ('thinking' in (body ?? {})) s.thinking = !!body.thinking;
        if ('effort' in (body ?? {})) {
          const want = body.effort == null || body.effort === '' ? undefined : String(body.effort);
          if (want && !effortLevelsFor(s.provider, s.model).includes(want)) throw new HttpError(400, `${s.model} has no "${want}" effort.`);
          s.effort = want;
        }
        return send(res, 200, summary(entry));
      }
      if (action === 'model' && m === 'POST') {
        if (entry.running) throw new HttpError(409, 'Wait for the reply to finish before switching models.');
        try { setModel(entry.session, String(body?.model ?? '')); } catch (e) { throw new HttpError(400, e.message); }
        rememberModel(entry.session);
        emitTo(entry, { type: 'model', model: entry.session.modelSpec });
        return send(res, 200, summary(entry));
      }
      if (action === 'btw' && parts[3] === 'stop' && m === 'POST') { entry.aside?.abort(); return send(res, 200, { ok: true }); }
      if (action === 'btw' && !parts[3] && m === 'POST') {
        const q = String(body?.question ?? '').trim();
        if (!q) throw new HttpError(400, 'Ask a question.');
        if (!entry.session.provider?.available) throw new HttpError(400, `${entry.session.provider?.name ?? 'The provider'} has no API key.`);
        mustHaveConsent(entry.session);
        return send(res, 202, { id: aside(entry, q.slice(0, 4000)) });
      }
      if (action === 'compact' && m === 'POST') {
        const r = await compactNow(entry, String(body?.instructions ?? '').slice(0, 2000));
        return send(res, 200, { ...(r ?? { before: null, after: null }), summary: summary(entry) });
      }
      if (action === 'turns' && m === 'GET') return send(res, 200, { turns: turnsOf(entry) });
      if (action === 'rewind' && m === 'POST') {
        if (entry.running || entry.busy) throw new HttpError(409, 'Stop the reply before rewinding files.');
        const id = Number(body?.turn);
        const turn = listTurns(entry.session).find((t) => t.id === id);
        if (!turn) throw new HttpError(404, 'That point is no longer available to rewind to.');
        const r = undoFrom(entry.session, id, { force: !!body?.force });
        const rel = (f) => path.relative(entry.session.cwd, f) || f;
        if (r.conflicts.length) return send(res, 409, { error: 'Some files were changed outside HieriesCode since then.', conflicts: r.conflicts.map(rel) });
        const files = [...r.restored, ...r.deleted].map(rel);
        emitTo(entry, { type: 'rewound', label: turn.label, turns: r.turns, files, moved: r.moved.length, skipped: r.skipped });
        return send(res, 200, { files, deleted: r.deleted.map(rel), skipped: r.skipped, turns: r.turns });
      }
      // (Checked first: an edit rewinds files, then sends the new text.)
      if (action === 'edit' && m === 'POST') mustHaveConsent(entry.session);
      // Edit a user message (screen 21): the conversation rewinds to just before it, the files its
      // turn and later turns changed go back, and the caller then sends the edited text as a new
      // prompt. body: { index (the message's position among the shown user messages), text (the
      // message's current text, to find it), force? }.
      if (action === 'edit' && m === 'POST') {
        if (entry.running || entry.busy) throw new HttpError(409, 'Stop the reply before editing a message.');
        const s = entry.session;
        const userIndex = Number(body?.index);
        const raw = String(body?.text ?? '').replace(/\s+/g, ' ').trim();
        if (!Number.isInteger(userIndex) || userIndex < 0) throw new HttpError(400, 'Bad message index.');
        if (!raw) throw new HttpError(400, 'The message to find cannot be empty.');
        // The page counts the user messages it shows; the conversation may also hold a compaction
        // summary as a user message (or have folded one into a kept message), so match on the text.
        const COMPACTED = 'This conversation was compacted to save context.';
        const squash = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
        let at = -1, ord = -1, seen = -1;
        for (let i = 0; i < s.messages.length; i++) {
          const msg = s.messages[i];
          if (msg?.role !== 'user') continue;
          ord++;
          const content = typeof msg.content === 'string' ? msg.content : '';
          const bodyText = content.startsWith(COMPACTED) ? content.split('\n\n---\n\n').pop() : content;
          const flat = squash(bodyText);
          if (flat === raw || flat.startsWith(raw)) {
            seen++;
            if (seen === userIndex) { at = i; break; }
          }
        }
        if (at === -1) throw new HttpError(404, 'That message is no longer in this conversation (it may have been compacted away).');
        // Put back the files the edited message's turn and every newer turn changed.
        const doomed = checkpoints(s).turns.filter((t) => (t.userAt ?? -1) >= ord);
        let files = [], skipped = [], turns = 0;
        if (doomed.length) {
          const r = undoFrom(s, doomed[0].id, { force: !!body?.force });
          if (r.conflicts.length) {
            const rel = (f) => path.relative(s.cwd, f) || f;
            throw new HttpError(409, `Some files were changed outside HieriesCode since then (${r.conflicts.map(rel).join(', ')}).`);
          }
          const rel = (f) => path.relative(s.cwd, f) || f;
          files = [...r.restored, ...r.deleted].map(rel);
          skipped = r.skipped;
          turns = r.turns;
        }
        s.messages = s.messages.slice(0, at);
        fixDanglingToolCalls(s.messages);
        s.contextTokens = estimateTokens(s.messages);
        s.modeAnnounced = null; // the mode note went with the edited message: say it again next turn
        try { s.persist?.(); } catch { /* saving must never break the edit */ }
        emitTo(entry, { type: 'edited', userIndex, turns, files, skipped });
        return send(res, 200, { ok: true, turns, files, skipped });
      }
      if (action === 'close' && m === 'POST') {
        interrupt(entry, true);
        for (const c of entry.clients) c.end();
        open.delete(entry.id);
        activity();
        return send(res, 200, { ok: true });
      }
      throw new HttpError(404, 'Not found.');
    }

    if (m === 'GET' && parts[0] === 'files') {
      const id = url.searchParams.get('session');
      const dir = id ? entryFor(id).session.cwd : cwd;
      return send(res, 200, { files: fileSuggestions(dir, String(url.searchParams.get('q') ?? '')).slice(0, 50).map((f) => ({ ...f, lines: f.dir ? null : lineCount(path.join(dir, f.name)) })) });
    }

    if (parts[0] === 'settings' && parts.length === 1) {
      if (m === 'GET') return send(res, 200, userSettings());
      if (m === 'PUT') {
        const b = body ?? {};
        const pick = (k, ok) => { if (k in b) { if (!ok(b[k])) throw new HttpError(400, `Bad value for ${k}.`); return true; } return false; };
        if (pick('model', (v) => typeof v === 'string' && v.includes(':'))) saveUserSetting('model', b.model);
        if (pick('fallbackModel', (v) => v === null || (typeof v === 'string' && v.includes(':')))) saveUserSetting('fallbackModel', b.fallbackModel ?? undefined);
        if (pick('mode', (v) => ['auto', 'manual', 'plan'].includes(v))) saveUserSetting('permissions', { ...(readJsonFile(USER_SETTINGS)?.permissions ?? {}), mode: b.mode });
        if (pick('autoThinking', (v) => typeof v === 'boolean')) saveUserSetting('autoThinking', b.autoThinking);
        if (pick('thinking', (v) => typeof v === 'boolean')) saveUserSetting('thinking', b.thinking);
        if (pick('autoCompact', (v) => typeof v === 'boolean')) saveUserSetting('autoCompact', b.autoCompact);
        // Open sessions follow the switches that apply mid-session.
        for (const e of open.values()) {
          if ('autoThinking' in b) e.session.autoThinking = b.autoThinking;
          if ('fallbackModel' in b) e.session.settings = { ...e.session.settings, fallbackModel: b.fallbackModel ?? undefined };
          if ('autoCompact' in b) e.session.settings = { ...e.session.settings, autoCompact: b.autoCompact };
        }
        return send(res, 200, userSettings());
      }
    }

    if (parts[0] === 'skills') {
      const id = url.searchParams.get('session');
      const skillsIn = (s) => [...s.skills.values()];
      const row = (x) => ({ name: x.name, description: x.description, scope: x.scope, editable: isEditableScope(x.scope), dir: shortPath(x.dir ?? ''), file: shortPath(x.file ?? '') });
      if (parts.length === 1 && m === 'GET') {
        const s = id ? entryFor(id).session : createSession({ cwd, settings: settings() });
        return send(res, 200, { skills: skillsIn(s).map(row) });
      }
      if (parts.length === 1 && m === 'POST') {
        const name = String(body?.name ?? '').trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new HttpError(400, 'A skill name uses letters, numbers, dots, dashes and underscores, and starts with a letter or number.');
        if (typeof body?.description !== 'string' || typeof body?.body !== 'string') throw new HttpError(400, 'A skill needs a description and a body (both text).');
        const s = id ? entryFor(id).session : createSession({ cwd, settings: settings() });
        if (skillsIn(s).some((x) => x.name === name)) throw new HttpError(409, `A skill named "${name}" already exists (${skillsIn(s).find((x) => x.name === name).scope}).`);
        const dest = path.join(HOME, 'skills');
        const written = writeSkillFile(dest, name, body.description, body.body);
        written.scope = 'user';
        refreshSkills();
        return send(res, 201, { skill: row(written) });
      }
      if (parts.length === 2) {
        const name = decodeURIComponent(parts[1]).toLowerCase();
        const s = id ? entryFor(id).session : createSession({ cwd, settings: settings() });
        const skill = skillsIn(s).find((x) => x.name === name);
        if (!skill) throw new HttpError(404, `No skill named "${name}".`);
        if (m === 'GET') {
          let text = '';
          try { text = fs.readFileSync(skill.file, 'utf8'); } catch { /* a skill deleted since the list was read */ }
          const { meta, body: rest } = parseFrontmatter(text);
          return send(res, 200, { skill: { name: skill.name, description: meta.description || skill.description, body: rest, scope: skill.scope, editable: isEditableScope(skill.scope), file: shortPath(skill.file) } });
        }
        if (!isEditableScope(skill.scope)) throw new HttpError(403, 'Built-in and .claude skills can\'t be edited here.');
        if (m === 'PUT') {
          if (typeof body?.description !== 'string' || typeof body?.body !== 'string') throw new HttpError(400, 'A skill needs a description and a body (both text).');
          const written = writeSkillFile(path.dirname(skill.file), skill.name, body.description, body.body);
          written.scope = skill.scope;
          refreshSkills();
          return send(res, 200, { skill: row(written) });
        }
        if (m === 'DELETE') {
          fs.rmSync(skill.dir, { recursive: true, force: true });
          refreshSkills();
          return send(res, 200, { ok: true });
        }
      }
    }

    if (m === 'GET' && parts[0] === 'agent-types') {
      const id = url.searchParams.get('session');
      const dir = id ? entryFor(id).session.cwd : cwd;
      const set = id ? entryFor(id).session.settings : settings();
      return send(res, 200, {
        types: [...loadAgentTypes(dir, set).values()].map((t) => ({ name: t.name, rank: t.rank, access: t.access ?? null, description: t.description, scope: t.scope, model: t.model ?? null, tools: t.tools ?? null, file: t.file ? shortPath(t.file) : null })),
        folders: agentDirs(dir).filter((d) => d.scope !== 'bundled').map((d) => ({ scope: d.scope, dir: shortPath(d.dir) })),
        limits: { maxCavalry: Number(set.maxCavalry) || FORCE_DEFAULTS.maxCavalry, maxInfantry: Number(set.maxInfantry) || FORCE_DEFAULTS.maxInfantry, maxAgentsPerTurn: Number(set.maxAgentsPerTurn) || FORCE_DEFAULTS.maxAgentsPerTurn },
      });
    }

    if (parts[0] === 'update' && opts.updates === false) {
      if (m === 'GET') return send(res, 200, { available: null, ...updateInfo() });
      throw new HttpError(403, 'This app is updated by the store it came from.');
    }

    if (m === 'GET' && parts[0] === 'update') {
      if (url.searchParams.get('check') === '0') return send(res, 200, { available: null, ...updateInfo() }); // cheap poll while restarting
      const available = await Promise.race([checkForUpdate(installRoot, path.join(HOME, 'update-check.json')), new Promise((r) => setTimeout(() => r(null), 20_000))]);
      return send(res, 200, { available, ...updateInfo() });
    }

    if (m === 'POST' && parts[0] === 'update') {
      const r = await performUpdate(installRoot);
      if (r.ok && r.changed) scheduleRestart();
      return send(res, 200, {
        ok: r.ok, from: r.from, to: r.to, changed: r.changed, warnings: r.warnings,
        ...(r.ok ? {} : { error: r.error, code: r.code, hint: r.hint }),
        restartPending, restartable: typeof opts.onRestart === 'function', turnsRunning: turnsRunning(),
      });
    }

    if (m === 'GET' && parts[0] === 'projects') {
      const here = { cwd, name: path.basename(cwd), updated: null, sessions: listSessions(cwd).length };
      const rest = listProjects().filter((p) => path.resolve(p.cwd) !== cwd && fs.existsSync(p.cwd));
      const recent = listProjects().find((p) => path.resolve(p.cwd) === cwd);
      const own = opts.listOwnFolder === false && !recent ? [] : [{ ...here, updated: recent?.updated ?? null }];
      return send(res, 200, { projects: [...own, ...rest].slice(0, 12).map((p) => ({ ...p, cwdShort: shortPath(p.cwd) })) });
    }

    if (m === 'GET' && parts[0] === 'models') {
      const id = url.searchParams.get('session');
      const s = id ? entryFor(id).session : null;
      const providers = s?.providers ?? getProviders(settings());
      const groups = Object.values(providers).filter((p) => p.available).map((p) => ({
        id: p.id, name: p.name, local: !!p.local,
        models: [...new Set([...(p.models ?? []), ...(p.defaultModel ? [p.defaultModel] : [])])].map((mid) => modelRow(p, mid)),
      }));
      return send(res, 200, { current: s?.modelSpec ?? null, groups });
    }

    if (m === 'GET' && parts[0] === 'custom-commands') {
      const id = url.searchParams.get('session');
      const s = id ? entryFor(id).session : null;
      return send(res, 200, { commands: manage.listCommands(s?.cwd ?? cwd, s?.settings ?? settings()) });
    }

    if (parts[0] === 'commands' && (parts.length > 1 || m === 'POST')) {
      const id = url.searchParams.get('session');
      const s = id ? entryFor(id).session : null;
      const dir = s?.cwd ?? cwd;
      const set = s?.settings ?? settings();
      if (parts.length === 1) { const r = manage.createCommand(dir, body ?? {}); refreshManaged(); return send(res, 201, { command: { name: r.name, scope: r.scope } }); }
      const name = decodeURIComponent(parts[1]);
      if (m === 'GET') return send(res, 200, { command: manage.getCommand(dir, set, name) });
      if (m === 'PUT') { manage.updateCommand(dir, set, name, body ?? {}); refreshManaged(); return send(res, 200, { ok: true }); }
      if (m === 'DELETE') { manage.deleteCommand(dir, set, name); refreshManaged(); return send(res, 200, { ok: true }); }
    }

    if (parts[0] === 'mcp') {
      const id = url.searchParams.get('session');
      const s = id ? entryFor(id).session : null;
      const dir = s?.cwd ?? cwd;
      if (parts.length === 1 && m === 'GET') return send(res, 200, { servers: manage.listMcp(dir, s, s?.settings ?? settings(dir)), files: { user: shortPath(path.join(HOME, 'mcp.json')), project: shortPath(path.join(dir, '.mcp.json')) } });
      if (parts.length === 1 && m === 'POST') { const r = manage.saveMcp(dir, body ?? {}, { create: true }); refreshManaged(); return send(res, 201, { server: { name: r.name, scope: r.scope } }); }
      if (parts.length === 3 && parts[2] === 'enabled' && m === 'PUT') { manage.setBundledMcp(dir, decodeURIComponent(parts[1]), body?.enabled !== false); refreshManaged(); return send(res, 200, { ok: true }); }
      if (parts.length === 2 && m === 'PUT') { const r = manage.saveMcp(dir, { ...(body ?? {}), name: decodeURIComponent(parts[1]) }, { create: false }); refreshManaged(); return send(res, 200, { server: { name: r.name, scope: r.scope } }); }
      if (parts.length === 2 && m === 'DELETE') { manage.deleteMcp(dir, url.searchParams.get('scope'), decodeURIComponent(parts[1])); refreshManaged(); return send(res, 200, { ok: true }); }
    }

    if (parts[0] === 'hooks') {
      const id = url.searchParams.get('session');
      const dir = id ? entryFor(id).session.cwd : cwd;
      if (parts.length === 1 && m === 'GET') return send(res, 200, { hooks: manage.listHooks(dir), events: HOOK_EVENTS, files: { user: shortPath(USER_SETTINGS), project: shortPath(path.join(projectDir(dir), 'settings.json')) } });
      if (parts.length === 1 && m === 'POST') { const r = manage.createHook(dir, body ?? {}); refreshManaged(); return send(res, 201, { hook: { id: r.id, scope: r.scope } }); }
      if (parts.length === 2 && m === 'PUT') { manage.updateHook(dir, decodeURIComponent(parts[1]), body ?? {}); refreshManaged(); return send(res, 200, { ok: true }); }
      if (parts.length === 2 && m === 'DELETE') { manage.deleteHook(dir, decodeURIComponent(parts[1])); refreshManaged(); return send(res, 200, { ok: true }); }
    }

    if (m === 'GET' && parts[0] === 'commands') {
      const id = url.searchParams.get('session');
      const s = id ? entryFor(id).session : createSession({ cwd, settings: settings() });
      const row = (kind) => (x) => ({ name: x.name, description: x.description ?? '', kind, scope: x.scope ?? null });
      return send(res, 200, {
        commands: [
          { name: 'init', description: 'Write a HIERIES.md for this project', kind: 'builtin', scope: null },
          ...[...s.commands.values()].map(row('command')),
          ...[...s.skills.values()].map(row('skill')),
        ],
      });
    }

    if (parts[0] === 'consent' && parts.length === 1 && opts.consent) {
      if (m === 'PUT') {
        if (typeof body?.online !== 'boolean') throw new HttpError(400, 'Send { online: true } or { online: false }.');
        await opts.consent.set(body.online);
      }
      if (m === 'PUT' || m === 'GET') return send(res, 200, { online: !!opts.consent.get() });
    }

    if (m === 'GET' && parts[0] === 'local-models' && parts.length === 1) return send(res, 200, { apps: await findLocal(getProviders(settings())) });

    // Sign in with OpenRouter: POST starts it (the page opens the address in the browser), GET says how it went.
    if (parts[0] === 'openrouter-sign-in' && parts.length === 1) {
      if (m === 'POST') {
        signIn?.cancel?.();
        const flow = await startSignIn(getProviders(settings()).openrouter.baseUrl);
        const mine = signIn = { state: 'waiting', cancel: flow.cancel };
        flow.key.then((key) => putKey('openrouter', key)).then(
          () => { if (signIn === mine) signIn = { state: 'done' }; },
          (e) => { if (signIn === mine) signIn = { state: 'failed', error: String(e?.message ?? e) }; });
        return send(res, 201, { url: flow.url });
      }
      if (m === 'GET') return send(res, 200, { state: signIn?.state ?? 'none', error: signIn?.error ?? null });
      if (m === 'DELETE') { signIn?.cancel?.(); signIn = null; return send(res, 200, { ok: true }); }
    }

    // Delete what HieriesCode recorded, and every saved key. Only for a host that offers it.
    if (m === 'DELETE' && parts[0] === 'data' && parts.length === 1 && opts.eraseData) {
      if ([...open.values()].some((e) => e.running || e.busy)) throw new HttpError(409, 'A reply is still running. Stop it first.');
      for (const e of open.values()) { e.aside?.abort(); for (const c of e.clients) c.end(); }
      open.clear();
      uploads.clear();
      activity();
      const keys = keyStore.load();
      for (const name of Object.keys(keys)) { await keyStore.remove(name); if (process.env[name] === keys[name]) delete process.env[name]; }
      refreshProviders();
      await opts.consent?.set(false);
      const left = eraseRecorded();
      await opts.eraseData(left);
      return send(res, 200, { ok: true, left });
    }

    if (parts[0] === 'providers') {
      if (parts.length === 1 && m === 'GET') return send(res, 200, { providers: providerList() });
      if (parts.length === 3 && parts[2] === 'models' && m === 'GET') {
        const p = getProviders(settings())[parts[1]];
        if (!p?.available) throw new HttpError(404, `${parts[1]} isn't set up.`);
        let list;
        try { list = await modelsFor(p, { all: true }); } catch (e) { throw new HttpError(502, `Could not list ${p.name}'s models: ${String(e?.message ?? e).slice(0, 200)}`); }
        return send(res, 200, { models: list.slice(0, 2000).map((x) => modelRow(p, x.id, x)) });
      }
      if (parts.length === 3 && parts[2] === 'key' && m === 'PUT') return send(res, 200, await putKey(parts[1], body?.key));
      if (parts.length === 3 && parts[2] === 'key' && m === 'DELETE') return send(res, 200, await deleteKey(parts[1]));
    }

    throw new HttpError(404, 'Not found.');
  }

  function events(req, res, entry) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const last = Number(req.headers['last-event-id'] ?? new URL(req.url, 'http://x').searchParams.get('after') ?? 0) || 0;
    res.write(': connected\n\n');
    // The page fell behind the replay buffer (a long chat rotates it fast): rebuild its transcript
    // from the session itself, so a reconnect shows the whole conversation again, not a partial one.
    let written = 0;
    if (last > 0 && entry.events.length && last < entry.events[0].seq - 1) {
      const agents = [...(entry.session.forces?.agents?.values() ?? [])];
      const fresh = [{ type: 'transcript_reset' }, ...replayEvents(entry.session.messages.slice(1), agents),
        ...[...entry.pending.values()].map((x) => x.request)]; // waiting approval/plan cards come back
      for (const e of fresh) {
        const ev = { ...plain(e), seq: ++entry.seq, at: Date.now() };
        const data = JSON.stringify(ev);
        entry.events.push({ seq: ev.seq, data });
        res.write(`id: ${ev.seq}\ndata: ${data}\n\n`);
        written = ev.seq;
      }
      if (entry.events.length > REPLAY) entry.events.splice(0, entry.events.length - REPLAY);
    }
    for (const e of entry.events) if (e.seq > last && e.seq > written) res.write(`id: ${e.seq}\ndata: ${e.data}\n\n`);
    entry.clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => { clearInterval(ping); entry.clients.delete(res); });
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'Bad path.' }); }
    const root = path.resolve(distDir);
    let file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
    if (file !== root && !file.startsWith(root + path.sep)) return send(res, 403, { error: 'Forbidden.' });
    let st = null;
    try { st = fs.statSync(file); } catch { /* fall through to index.html */ }
    if (!st || st.isDirectory()) {
      // Unknown paths that look like files are 404s; everything else is the app (index.html).
      if (!st && path.extname(file)) return send(res, 404, { error: 'Not found.' });
      file = path.join(root, 'index.html');
      try { st = fs.statSync(file); } catch { return missingBuild(res); }
    }
    const isHtml = file.endsWith('.html');
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': isHtml ? 'no-store' : rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', // only built assets carry a hash in their name
      ...(isHtml ? { 'Content-Security-Policy': PAGE_CSP } : {}),
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  function missingBuild(res) {
    const html = '<!doctype html><meta charset="utf-8"><title>HieriesCode</title>' +
      '<body style="font:15px system-ui;margin:3rem;color:#1b2a4a"><h1>HieriesCode</h1>' +
      '<p>The web app has not been built yet. Run <code>pnpm --dir web install</code> and ' +
      '<code>pnpm --dir web build</code>, then reload this page.</p></body>';
    res.writeHead(503, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP, 'Cache-Control': 'no-store' });
    res.end(html);
  }

  // ── The server ────────────────────────────────────────────────────────────
  const server = http.createServer(async (req, res) => {
    let url;
    try {
      // Host check first: a page on another site that re-points its DNS name at 127.0.0.1 sends its own Host.
      if (!allowedHosts().has(String(req.headers.host ?? '').toLowerCase())) throw new HttpError(403, 'Unexpected Host header.');
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedOrigins().has(String(origin).toLowerCase())) throw new HttpError(403, 'Cross-origin requests are not allowed.');
      url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        if (!sameToken(req.headers[TOKEN_HEADER], token)) throw new HttpError(401, 'Missing or wrong token. Open HieriesCode from the link h-chat web printed.');
        await api(req, res, url);
      } else {
        serveStatic(req, res, url);
      }
    } catch (e) {
      const status = e instanceof HttpError || e instanceof manage.ManageError ? e.status : 500;
      if (status === 500) log(`error: ${req.method} ${url?.pathname ?? ''}: ${e?.message ?? e}`);
      if (!res.headersSent) send(res, status, { error: e?.message ?? 'Server error.' });
      else res.end();
    }
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 0; // the event stream stays open

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, host, () => { server.off('error', reject); resolve(); });
  });
  port = server.address().port;

  const close = () => new Promise((resolve) => {
    signIn?.cancel?.();
    if (opts.consent) setOnlineGate(null);
    stopRateWatch();
    clearTimeout(restartTimer);
    clearTimeout(activityTimer);
    for (const t of rateTimers.values()) clearTimeout(t);
    for (const entry of open.values()) {
      entry.controller?.abort();
      for (const c of entry.clients) c.end();
    }
    open.clear();
    server.close(() => resolve());
    server.closeAllConnections?.();
  });

  /** Stop the reply running in a session, as the page's stop button does. False when none runs. */
  const stopTurn = (id) => { const entry = open.get(String(id ?? '')); return entry ? interrupt(entry, false) : false; };

  return { port, token, url: `http://127.0.0.1:${port}/#token=${token}`, close, stopTurn, server };
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/** The JSON body (at most 1 MB). Requires Content-Type: application/json, which a plain HTML form can't send. */
async function readJson(req) {
  const type = String(req.headers['content-type'] ?? '');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request body too large.');
    chunks.push(chunk);
  }
  if (!size) return {};
  if (!/^application\/json\b/i.test(type)) throw new HttpError(415, 'Send JSON.');
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { throw new HttpError(400, 'The body is not valid JSON.'); }
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
/** The event with terminal colour codes taken out of its text (summaries are coloured for the CLI). */
function plain(event) {
  const out = { ...event };
  for (const k of ['summary', 'text']) if (typeof out[k] === 'string' && out[k].includes('\x1b')) out[k] = out[k].replace(ANSI, '');
  return out;
}

/** The path with the home folder shown as ~. */
function shortPath(p) {
  const home = os.homedir();
  return home && (p === home || p.startsWith(home + path.sep)) ? '~' + p.slice(home.length) : p;
}

/** The current git branch, read from .git/HEAD (no git process); null outside a repository. */
export function gitBranch(cwd) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    try {
      let gitDir = dotGit;
      if (fs.statSync(dotGit).isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (!m) return null;
        gitDir = path.resolve(dir, m[1].trim());
      }
      const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
      const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
      return ref ? ref[1] : head.slice(0, 7);
    } catch { /* not here */ }
    if (path.dirname(dir) === dir) return null;
  }
}

/** Events after which the host's view of the sessions (opts.onActivity) is out of date. */
const ACTIVITY_EVENTS = new Set(['turn_start', 'turn_end', 'turn_error', 'permission_request', 'plan_request', 'question_request', 'request_closed', 'title']);

/** The name the user gave a session, else its first message; null before that. */
function sessionTitle(s) {
  const first = s.messages.find((m) => m.role === 'user');
  return s.customTitle || (first ? titleOf(first.content) : null);
}

/** A session title: the first thing the user asked, on one line (as sessions.js saves it). */
function titleOf(content) {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => p?.text ?? '').join(' ') : String(content?.text ?? '');
  return text.replace(/<(file|folder|attachment|document)\b[\s\S]*?<\/\1>/g, '').replace(/<system-note>[\s\S]*?<\/system-note>/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || null;
}

/** True when a folder has nothing in it but hidden files (screen 20f). */
function isEmptyFolder(dir) {
  try { return !fs.readdirSync(dir).some((n) => !n.startsWith('.')); } catch { return false; }
}

/** Context and usage numbers for the Session panel (18). */
/** Delete the upload folders a conversation's messages point to. */
function removeUploads(messages) {
  const root = UPLOADS_DIR + path.sep;
  const ids = new Set();
  const re = new RegExp(`${root.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}([0-9a-f]{18})`, 'g');
  for (const m of messages ?? []) {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    for (const x of text.matchAll(re)) ids.add(x[1]);
    for (const a of [...(m.images ?? []), ...(m.documents ?? [])]) { const x = /([0-9a-f]{18})/.exec(path.relative(UPLOADS_DIR, a.path ?? '')); if (x && String(a.path).startsWith(root)) ids.add(x[1]); }
  }
  for (const id of ids) fs.rmSync(uploadDir(id), { recursive: true, force: true });
}

/** The shared request queue of a session's key, for the side panel. */
function rateOf(s) {
  if (!s.provider?.rpm) return { rateWaiting: 0, rateByWho: null };
  const q = queueState(s.provider, s.provider.apiKey ?? null);
  return { requestsLastMinute: q.used, rateWaiting: q.waiting.length, rateByWho: q.byWho };
}

/** The "rate" event: { used, rpm, waiting, byWho }. */
function rateEvent(s) {
  const q = s.provider?.rpm ? queueState(s.provider, s.provider.apiKey ?? null) : null;
  return { used: q?.used ?? 0, rpm: s.provider?.rpm ?? null, waiting: q?.waiting.length ?? 0, byWho: q?.byWho ?? null };
}

function usageOf(s) {
  const t = s.totals ?? {};
  const window = s.contextWindow ?? (Number(s.settings?.contextWindow) || null) ?? pinnedContextWindow(s.provider, s.model);
  return {
    contextTokens: currentTokens(s),
    contextWindow: window ?? FALLBACK_CONTEXT_WINDOW,
    contextWindowKnown: !!window,
    compactAt: Number(s.settings?.compactThreshold) || DEFAULT_COMPACT_THRESHOLD,
    autoCompact: s.settings?.autoCompact !== false,
    requests: t.requests ?? 0, inTokens: t.inTokens ?? 0, outTokens: t.outTokens ?? 0, cachedTokens: t.cachedTokens ?? 0,
    retries: t.retries ?? 0, fallbacks: t.fallbacks ?? 0, turns: t.turns ?? 0,
    ttftMs: avgTtftMs(t), tokensPerSec: avgTokensPerSec(t),
    requestsLastMinute: s.provider ? requestsLastMinute(s.provider) : 0, rpm: s.provider?.rpm ?? null,
    ...rateOf(s),
  };
}

/** The settings the Settings page edits, from the user settings file. */
function userSettings() {
  const u = readJsonFile(USER_SETTINGS) ?? {};
  return {
    model: u.model ?? null, fallbackModel: u.fallbackModel ?? null, mode: u.permissions?.mode ?? 'auto',
    autoThinking: u.autoThinking !== false, thinking: u.thinking !== false, autoCompact: u.autoCompact !== false,
    file: shortPath(USER_SETTINGS),
  };
}

function readJsonFile(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } }

/** Lines added and removed between two texts (counted as multisets, good enough for a summary). */
export function lineDelta(before, after) {
  const count = new Map();
  for (const l of before ? before.split('\n') : []) count.set(l, (count.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of after ? after.split('\n') : []) {
    const n = count.get(l) ?? 0;
    if (n > 0) count.set(l, n - 1); else added++;
  }
  let removed = 0;
  for (const n of count.values()) removed += n;
  return { added, removed };
}

/** Effort levels the model takes: the provider's list (Anthropic), else low/medium/high when it has an effort setting. */
function effortLevelsFor(provider, model) {
  if (!provider) return [];
  if (provider.effortLevels) return provider.effortLevels;
  return effortFields(provider, model, 'medium') === null ? [] : ['low', 'medium', 'high'];
}

/** One model for the picker: { spec, id, provider, context, vision, tools }. */
function modelRow(p, id, listed = {}) {
  const mo = p.modelOptions?.[id] ?? {};
  return {
    spec: `${p.id}:${id}`, id, provider: p.id,
    context: FALLBACK_CONTEXT_WINDOW, // every model on this platform is treated as 1M tokens
    vision: supportsVision(p, id),
    tools: mo.tools !== false && listed.supports_tools !== false,
  };
}

/** Save the chosen model as the default and add it to the list, as /model does in the CLI. */
function rememberModel(session) {
  try {
    saveUserSetting('model', session.modelSpec);
    if (!(session.provider.models ?? []).includes(session.model)) {
      session.provider.models = [...(session.provider.models ?? []), session.model];
      addUserSettingItem('models', session.modelSpec);
    }
  } catch { /* the choice still applies to this session */ }
}

/** Lines in a text file for the @ list, or null when it is large or unreadable. */
function lineCount(full) {
  try {
    const st = fs.statSync(full);
    if (!st.isFile() || st.size > 512 * 1024) return null;
    const buf = fs.readFileSync(full);
    if (buf.subarray(0, 8000).includes(0)) return null;
    let n = 1;
    for (const b of buf) if (b === 10) n++;
    return buf.length && buf[buf.length - 1] === 10 ? n - 1 : n;
  } catch { return null; }
}

/**
 * Events that redraw a saved conversation when it is resumed: each user message starts a turn,
 * assistant text and tool calls follow, and each turn ends with an (empty) footer.
 */
export function replayEvents(messages, agents = []) {
  const out = [];
  const names = new Map();
  const inputs = new Map();
  // Saved Cavalry and Infantry, found by the tool call that sent them.
  const byCall = new Map((agents ?? []).filter((a) => a?.callId).map((a) => [a.callId, a]));
  let open = false;
  const end = () => { if (open) out.push({ type: 'turn_end', stats: { replayed: true } }); open = false; };

  /** An assistant or tool message as events (tag: the agent it belongs to, if any). */
  const step = (m, tag) => {
    const t = tag ? { agent: tag } : {};
    if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content : '';
      if (text.trim()) { out.push({ type: 'text_delta', text, ...t }); out.push({ type: 'reply_end', ...t }); }
      for (const tc of m.tool_calls ?? []) {
        let input = {};
        try { input = JSON.parse(tc.function?.arguments || '{}'); } catch { /* keep {} */ }
        names.set(tc.id, tc.function?.name);
        inputs.set(tc.id, input);
        out.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input, ...t });
        const a = byCall.get(tc.id);
        if (a) agent(a);
      }
    } else if (m.role === 'tool') {
      const content = String(m.content ?? '');
      const name = names.get(m.tool_call_id) ?? 'tool';
      const first = content.split('\n').find((l) => l.trim()) ?? '';
      out.push({
        type: 'tool_result', id: m.tool_call_id, name, content, isError: /^(Error|The user denied|Permission to use|The user stopped)/.test(content),
        summary: first.length > 100 ? first.slice(0, 99) + '…' : first,
        ...(name === 'todo_write' && Array.isArray(inputs.get(m.tool_call_id)?.todos) ? { display: { kind: 'todos', todos: inputs.get(m.tool_call_id).todos } } : {}),
        ...t,
      });
    }
  };
  const agent = (a) => {
    byCall.delete(a.callId);
    const tag = { id: a.id, rank: a.rank, parentId: a.parentId ?? null };
    out.push({ type: 'agent_start', agent: tag, id: a.id, rank: a.rank, agentType: a.type, description: a.description, parentId: a.parentId ?? null,
      callId: a.callId, files: a.files ?? [], access: a.access, model: a.model, replayed: true });
    for (const m of a.messages ?? []) if (m.role !== 'user' && m.role !== 'system') step(m, tag);
    out.push({ type: 'agent_end', agent: tag, id: a.id, state: a.state, report: a.report ?? null, changedFiles: a.changedFiles ?? [], stats: a.stats ?? null, replayed: true });
  };

  for (const m of messages) {
    if (m.role === 'user') {
      const raw = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.filter((x) => x?.type === 'text').map((x) => x.text).join('\n') : String(m.content?.text ?? '');
      if (/^<(verify|self-review|render)>/.test(raw.trim())) continue; // the agent loop talking to the model (check, self-review, screenshots)
      const notes = [...raw.matchAll(/<file path="([^"]+)"/g)].map((x) => `Attached ${x[1]}`)
        .concat([...raw.matchAll(/<attachment name="([^"]+)"[^>]*?(?: info="([^"]*)")?>/g)].map((x) => `Attached ${x[1]}${x[2] ? ` (${x[2]})` : ''}`));
      const text = raw.replace(/<system-note>[\s\S]*?<\/system-note>/g, '').replace(/\n*<(file|folder|attachment)\b[\s\S]*?<\/\1>/g, '').trim();
      if (!text && !notes.length) continue;
      end();
      out.push({ type: 'turn_start', text, notes, expanded: null, replayed: true });
      open = true;
      continue;
    }
    if (!open) { out.push({ type: 'turn_start', text: '', notes: [], expanded: null, replayed: true }); open = true; }
    step(m, null);
  }
  end();
  return out;
}

/** Plain numbers from runTurn's stats. */
function turnStats(s) {
  if (!s || typeof s !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(s)) if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') out[k] = v;
  return out;
}
