// The key pool: with several NVIDIA keys saved (h-chat login nvidia-<name>), Cavalry and Infantry
// can spread their requests over them instead of queueing on the main key's 40 a minute.
//
// Opt in per project or user with settings: "keyPool": ["nvidia", "nvidia-work"]. The main session
// keeps its own key; each agent request goes to the pooled key with the most room left that minute.
// `h-chat keys test` checks whether two keys really have separate limits. If they turn out to share
// one, "keyPoolShared": true is saved and the pool is switched off.
import axios from 'axios';
import { roomLeft, acquire } from './ratelimit.js';

/** The available providers named in settings.keyPool (only NVIDIA-type ones with a key). */
export function poolProviders(providers, settings = {}) {
  if (settings.keyPoolShared === true) return [];
  const ids = Array.isArray(settings.keyPool) ? settings.keyPool : [];
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    const p = providers?.[id];
    if (!p || p.type !== 'nvidia' || !p.apiKey || seen.has(p.apiKey)) continue;
    seen.add(p.apiKey);
    out.push(p);
  }
  return out;
}

/**
 * The keys an agent request on `provider` should try, best first. For the main session (priority 0)
 * or without a pool it is just `fallbackKeys`. For Cavalry and Infantry on an NVIDIA model with a pool
 * of two or more keys: the pooled keys other than the main session's, most room left first; then the
 * main key, then the rest of fallbackKeys (used only if a key is refused).
 */
export function agentKeys({ provider, providers, settings = {}, priority = 0, mainKey = null, fallbackKeys = [] }) {
  if (!priority || provider?.type !== 'nvidia') return fallbackKeys;
  const pool = poolProviders(providers, settings);
  if (pool.length < 2) return fallbackKeys;
  const others = pool.filter((p) => p.apiKey !== mainKey);
  const ranked = others
    .map((p) => ({ key: p.apiKey, room: roomLeft({ ...provider, apiKey: p.apiKey }, p.apiKey) }))
    .sort((a, b) => b.room - a.room)
    .map((x) => x.key);
  const keys = [...ranked];
  if (mainKey && !keys.includes(mainKey)) keys.push(mainKey);
  for (const k of fallbackKeys) if (!keys.includes(k)) keys.push(k);
  return keys;
}

/** A tiny non-streaming request (1 output token). Resolves to the HTTP status. */
async function tinyRequest(provider, key, model) {
  try {
    const r = await axios.post(`${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`,
      { model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false },
      { headers: { Authorization: `Bearer ${key}` }, timeout: 60_000, validateStatus: () => true });
    return r.status;
  } catch {
    return 0;
  }
}

/**
 * Do two keys have separate limits? Uses up key A's minute (rpm requests through the shared queue),
 * sends one more on A outside the queue to see the server refuse it, then one on B.
 * Returns { verdict: 'separate' | 'shared' | 'inconclusive', requests, detail }.
 * send(provider, key, model) → status can be replaced in tests.
 */
export async function testKeys(a, b, { model, send = tinyRequest, onProgress = () => {}, concurrency = 8 } = {}) {
  const rpm = Number(a.rpm) || 40;
  model ??= a.defaultModel;
  let done = 0;
  let requests = 0;
  const statuses = [];
  const queue = Array.from({ length: rpm }, (_, i) => i);
  const worker = async () => {
    while (queue.length) {
      queue.pop();
      const arrived = await acquire(a, a.apiKey, { priority: 0 });
      requests++;
      try { statuses.push(await send(a, a.apiKey, model)); } finally { arrived(); }
      onProgress(++done, rpm);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rpm) }, worker));
  const failedEarly = statuses.filter((s) => s !== 200);
  if (failedEarly.some((s) => s !== 429)) {
    return { verdict: 'inconclusive', requests, detail: `some requests on ${a.id} failed (HTTP ${[...new Set(failedEarly)].join(', ')}), so the test could not fill its minute.` };
  }
  // Over A's limit on purpose (outside the queue): the server should refuse it.
  requests++;
  const over = await send(a, a.apiKey, model);
  if (over !== 429 && !failedEarly.length) {
    return { verdict: 'inconclusive', requests, detail: `the server accepted request ${rpm + 1} on ${a.id} within a minute, so its limit isn't ${rpm} a minute and the test can't tell.` };
  }
  requests++;
  const onB = await send(b, b.apiKey, model);
  if (onB === 429) return { verdict: 'shared', requests, detail: `${b.id} was refused while ${a.id} was at its limit: the two keys share one limit.` };
  if (onB === 200) return { verdict: 'separate', requests, detail: `${b.id} still worked while ${a.id} was at its limit: each key has its own limit.` };
  return { verdict: 'inconclusive', requests, detail: `the request on ${b.id} failed with HTTP ${onB || 'network error'}.` };
}
