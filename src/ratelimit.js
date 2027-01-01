// The shared request queue: every model request (main session, Cavalry, Infantry, summaries) asks
// here for a slot before it goes out, so together they stay under a provider's requests-per-minute
// limit (NVIDIA NIM: 40 a minute per key).
//
// - Taking a slot is one synchronous step (check the count and record the request), so requests
//   started at the same moment can't all slip through.
// - Waiting requests are released one at a time, by priority (main 0, Cavalry 1, Infantry 2), then
//   oldest first. Lower priorities can't use the last few slots of the minute, so the conversation
//   the user is watching never freezes behind background agents.
// - The count is kept in a ledger file per key under ~/.hierieschat/rate/, behind a lock file, so
//   several h-chat processes (terminal and web app) share one limit. If the file can't be used the
//   count falls back to memory. HIERIES_RATE_LEDGER=0 turns the file off.
// - A provider counts a request when it arrives, which can be well after its slot was granted (a
//   cold connection, a busy process). So a slot's window starts when the caller reports the request
//   as arrived, not at the grant; otherwise a slow burst followed by a fast one a window later
//   would reach the provider as two bursts in one window.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.js';

let WINDOW_MS = 60_000;
/** Slots of each minute kept for the main session (see allowedFor). */
export const DEFAULT_RESERVE = 4;
/** How long a lock file may live before another process treats it as abandoned. */
const STALE_LOCK_MS = 5_000;
/** Tries in a row at a lock that is refused rather than held, before giving up on the ledger. */
const MAX_REFUSED = 20;
/** Recheck at least this often while waiting: another process may have freed or used slots. */
const POLL_MS = 2_000;
/**
 * The most a request's arrival may move its slot past the grant. Also how much longer the slot of a
 * request that was never reported is held. Some providers only answer once the model starts
 * replying, so without a cap slow models would waste much of the limit.
 */
const MAX_ARRIVAL_MS = 2_000;

export const PRIORITY = { main: 0, cavalry: 1, infantry: 2 };
const WHO = ['main', 'cavalry', 'infantry'];

/** Tests: shorten the window. */
export function _setWindowMs(ms) { WINDOW_MS = ms; }
export const windowMs = () => WINDOW_MS;

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

// ── Buckets ─────────────────────────────────────────────────────────────────
// One bucket per API key (or per provider when there is no key). The key itself is never stored:
// buckets and ledger files are named by a hash of it.
const buckets = new Map();
let seq = 0;

export const bucketId = (provider, key) =>
  crypto.createHash('sha1').update(String(key ?? provider?.apiKey ?? `provider:${provider?.id ?? '?'}`)).digest('hex').slice(0, 16);

function bucketFor(provider, key) {
  const id = bucketId(provider, key);
  let b = buckets.get(id);
  if (!b) buckets.set(id, (b = { id, stamps: [], waiters: [], timer: null, rpm: null }));
  if (provider?.rpm) b.rpm = Number(provider.rpm);
  return b;
}

/** The time a slot's window counts from. Until the request is reported, assume the latest arrival. */
const countedAt = (s) => s.t + (s.pending ? MAX_ARRIVAL_MS : 0);

const ledgerOn = () => process.env.HIERIES_RATE_LEDGER !== '0';
const ledgerDir = () => path.join(HOME, 'rate');

const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ } };

/**
 * Run fn(stamps) → stamps with the bucket's ledger locked, and keep what it returns. Falls back to
 * the in-memory list when the ledger file can't be used. Synchronous on purpose: nothing else in
 * this process can run between reading the count and recording a request.
 */
function withLedger(b, fn) {
  const prune = (list) => { const cut = Date.now() - WINDOW_MS; return list.filter((s) => countedAt(s) > cut); };
  if (!ledgerOn()) {
    b.stamps = prune(fn(prune(b.stamps)));
    return b.stamps;
  }
  const dir = ledgerDir();
  const file = path.join(dir, `${b.id}.json`);
  const lock = `${file}.lock`;
  let fd = null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    let refused = 0;
    for (let i = 0; i < 200 && fd === null; i++) {
      try {
        fd = fs.openSync(lock, 'wx');
      } catch (e) {
        // Windows refuses a file that another process is just deleting (EPERM, not EEXIST). Falling
        // back to memory then would forget the other processes' requests, so try again. A folder
        // that can't be written gives the same error, but every time.
        if (e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY') {
          if (++refused >= MAX_REFUSED) throw e;
          sleepSync(2);
          continue;
        }
        if (e.code !== 'EEXIST') throw e;
        refused = 0;
        try { if (Date.now() - fs.statSync(lock).mtimeMs > STALE_LOCK_MS) fs.unlinkSync(lock); } catch { /* gone already */ }
        sleepSync(2);
      }
    }
    if (fd === null) throw new Error('rate ledger is locked');
    let stamps = [];
    try { stamps = JSON.parse(fs.readFileSync(file, 'utf8')).stamps ?? []; } catch { /* new or unreadable: start empty */ }
    stamps = prune(fn(prune(stamps)));
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ stamps }));
    fs.renameSync(tmp, file);
    b.stamps = stamps;
    return stamps;
  } catch {
    b.stamps = prune(fn(prune(b.stamps)));
    return b.stamps;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } try { fs.unlinkSync(lock); } catch { /* ignore */ } }
  }
}

/** How many requests in the window a priority may use: lower priorities leave slots for the main session. */
export function allowedFor(rpm, priority, reserve = DEFAULT_RESERVE) {
  if (!rpm) return Infinity;
  const r = Math.min(reserve, Math.max(0, rpm - 1));
  if (priority >= 2) return Math.max(1, rpm - r);
  if (priority === 1) return Math.max(1, rpm - Math.ceil(r / 2));
  return rpm;
}

const byOrder = (a, b) => a.priority - b.priority || a.seq - b.seq;

/** Release waiters in order while there is room; schedule a recheck for the first one that must wait. */
function pump(b) {
  clearTimeout(b.timer);
  b.timer = null;
  b.waiters.sort(byOrder);
  while (b.waiters.length) {
    const w = b.waiters[0];
    let granted = false;
    let waitMs = 0;
    withLedger(b, (stamps) => {
      granted = false;
      const limit = allowedFor(b.rpm, w.priority, w.reserve);
      if (stamps.length < limit) {
        granted = true;
        return [...stamps, { t: Date.now(), who: WHO[w.priority] ?? 'main', pid: process.pid, agent: w.agentId ?? null, id: slotId(w), pending: true }];
      }
      // The slot that frees soonest is the (count - limit + 1)th oldest.
      const sorted = stamps.map(countedAt).sort((x, y) => x - y);
      const idx = Math.max(0, stamps.length - limit);
      waitMs = Math.max(50, sorted[idx] + WINDOW_MS - Date.now() + 50);
      return stamps;
    });
    if (!granted) {
      if (!w.told) { w.told = true; w.onWait?.(Math.ceil(waitMs / 1000)); }
      // Not unref'd: a request waiting for its slot must keep the process alive.
      b.timer = setTimeout(() => pump(b), Math.min(waitMs, POLL_MS));
      notify(b);
      return;
    }
    b.waiters.shift();
    w.cleanup();
    w.resolve(arrivalReporter(b, slotId(w)));
  }
  notify(b);
}

const slotId = (w) => `${process.pid}-${w.seq}`;

/** The function a caller gets with its slot: starts the slot's window now. Only the first call counts. */
function arrivalReporter(b, id) {
  let reported = false;
  return () => {
    if (reported) return;
    reported = true;
    const now = Date.now();
    withLedger(b, (stamps) => stamps.map((s) => {
      if (s.id !== id) return s;
      const { pending, ...rest } = s;
      return { ...rest, t: Math.min(now, s.t + MAX_ARRIVAL_MS) };
    }));
    if (b.waiters.length) pump(b); // the slot now frees sooner than the timer assumed
  };
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Wait for a slot, then record the request. Resolves when the request may be sent, to a function the
 * caller must call once the request has reached the provider (its response started, or it failed).
 * opts: { priority (0 main, 1 Cavalry, 2 Infantry), agentId, signal, onWait(seconds), reserve }.
 * Providers without an rpm limit only have the request recorded (for the usage display).
 */
export function acquire(provider, key, opts = {}) {
  const b = bucketFor(provider, key);
  const priority = Number(opts.priority) || 0;
  if (!provider?.rpm) {
    const cut = Date.now() - WINDOW_MS;
    b.stamps = [...b.stamps.filter((s) => s.t > cut), { t: Date.now(), who: WHO[priority] ?? 'main', pid: process.pid, agent: opts.agentId ?? null }];
    return Promise.resolve(() => {});
  }
  if (opts.signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const w = {
      priority, seq: ++seq, since: Date.now(), agentId: opts.agentId ?? null, onWait: opts.onWait, reserve: opts.reserve ?? provider.reserveForMain ?? DEFAULT_RESERVE,
      resolve, reject, told: false,
      cleanup: () => opts.signal?.removeEventListener('abort', onAbort),
    };
    const onAbort = () => {
      const i = b.waiters.indexOf(w);
      if (i >= 0) b.waiters.splice(i, 1);
      w.cleanup();
      reject(abortError());
      pump(b);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    b.waiters.push(w);
    pump(b);
  });
}

/** Requests made with this key in the last window, across processes when the ledger is on. */
export function usedLastMinute(provider, key) {
  const b = bucketFor(provider, key);
  if (!provider?.rpm) { const cut = Date.now() - WINDOW_MS; return b.stamps.filter((s) => s.t > cut).length; }
  return withLedger(b, (s) => s).length;
}

/**
 * What the queue looks like for the UI: { used, rpm, byWho: { main, cavalry, infantry },
 * waiting: [{ agentId, priority, since }] }.
 */
export function queueState(provider, key) {
  const b = bucketFor(provider, key);
  const stamps = provider?.rpm ? withLedger(b, (s) => s) : b.stamps.filter((s) => s.t > Date.now() - WINDOW_MS);
  const byWho = { main: 0, cavalry: 0, infantry: 0 };
  for (const s of stamps) byWho[s.who in byWho ? s.who : 'main']++;
  return {
    used: stamps.length, rpm: provider?.rpm ?? null, byWho,
    waiting: b.waiters.map((w) => ({ agentId: w.agentId, priority: w.priority, since: w.since })),
  };
}

/** Free room in a key's window (rpm minus what was used), for choosing a key from a pool. */
export function roomLeft(provider, key) {
  if (!provider?.rpm) return Infinity;
  const b = bucketFor(provider, key);
  return Number(provider.rpm) - usedLastMinute(provider, key) - b.waiters.length;
}

// Listeners for queue changes (the web app sends "rate" events from them).
const listeners = new Set();
export function onQueueChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify(b) { for (const fn of listeners) { try { fn(b.id); } catch { /* a listener must not break the queue */ } } }

/** Tests: forget all in-memory state. */
export function _reset() {
  for (const b of buckets.values()) clearTimeout(b.timer);
  buckets.clear();
}
