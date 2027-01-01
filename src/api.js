// Streaming chat-completions client for any OpenAI-compatible provider (see providers.js).
import fs from 'node:fs';
import axios from 'axios';
import { contentWithImages, supportsVision } from './attachments.js';
import { MAX_IMAGES_SENT } from './images.js';
import { assertMaySend } from './online.js';
import { acquire, usedLastMinute } from './ratelimit.js';

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
  });

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
export const isAbort = (e) => e?.name === 'AbortError' || e?.name === 'CanceledError' || e?.code === 'ERR_CANCELED';

// Max tokens the model may write in ONE reply (not the context window). The model stops
// when it's done, so a high cap costs nothing; it just prevents cut-off files.
export const DEFAULT_MAX_TOKENS = Number(process.env.HIERIES_MAX_TOKENS) || 65536;

const base = (provider) => provider.baseUrl.replace(/\/+$/, '');
const headersFor = (provider, key) => ({
  ...(key ? { Authorization: `Bearer ${key}` } : {}),
  ...(provider.headers ?? {}),
});

// ── Requests-per-minute limit: the shared queue in ratelimit.js ──────────────

/** Requests sent in the last minute with this provider's (first) key, across h-chat processes. */
export function requestsLastMinute(provider) {
  return usedLastMinute(provider, provider?.apiKey ?? null);
}

async function readErrorBody(err) {
  const d = err.response?.data;
  if (!d) return err.message;
  if (typeof d.on === 'function') {
    let s = '';
    try { for await (const chunk of d) s += chunk; } catch { /* ignore */ }
    return s || err.message;
  }
  return typeof d === 'string' ? d : JSON.stringify(d);
}

// ── Model lists ─────────────────────────────────────────────────────────────
const modelCache = new Map();

/** All model IDs a provider offers (GET /models). Throws on failure. */
export async function listModels(provider) {
  const ck = provider.id + '|' + (provider.apiKey ?? '');
  if (modelCache.has(ck)) return modelCache.get(ck);
  if (provider.type === 'anthropic') {
    const { listAnthropicModels } = await import('./api-anthropic.js');
    const models = await listAnthropicModels(provider, provider.apiKey);
    modelCache.set(ck, models);
    return models;
  }
  const r = await axios.get(base(provider) + '/models', { headers: headersFor(provider, provider.apiKey), timeout: 10000 });
  const data = r.data?.data ?? r.data?.models ?? [];
  const models = data.map((m) => ({ ...m, id: m.id ?? m.name })).filter((m) => m.id);
  models.sort((a, b) => a.id.localeCompare(b.id));
  modelCache.set(ck, models);
  return models;
}

/**
 * Check that the provider accepts an API key (for `h-chat login`). Throws the request's error;
 * a 401 or 403 status means the key was refused. Some model lists are public (NVIDIA, OpenRouter),
 * so those providers get a request that needs a valid key.
 */
export async function verifyKey(provider, key) {
  if (provider.type === 'anthropic') {
    const { listAnthropicModels } = await import('./api-anthropic.js');
    await listAnthropicModels(provider, key, { limit: 1 });
    return;
  }
  const headers = headersFor(provider, key);
  if (provider.type === 'nvidia' && provider.defaultModel) {
    await axios.post(base(provider) + '/chat/completions',
      { model: provider.defaultModel, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false },
      { headers, timeout: 60000 });
  } else if (provider.type === 'openrouter') {
    await axios.get(base(provider) + '/key', { headers, timeout: 10000 });
  } else {
    await axios.get(base(provider) + '/models', { headers, timeout: 10000 });
  }
}

/**
 * The models to offer for a provider: its pinned `models` when it has some, otherwise (or with
 * all = true) everything GET /models returns. Throws only when the full list is needed and fails.
 */
export async function modelsFor(provider, { all = false } = {}) {
  if (!all && provider.models?.length) return provider.models.map((id) => ({ id, owned_by: id.split('/')[0] }));
  return listModels(provider);
}

/**
 * Info about one model (context window etc. when the provider reports it).
 * Returns the model's entry, null if the list loaded but doesn't contain it,
 * or undefined if the list couldn't be loaded.
 */
export async function fetchModelInfo(provider, model) {
  try {
    const all = await listModels(provider);
    return all.find((m) => m.id === model) ?? null;
  } catch {
    return undefined;
  }
}

/** The extracted text of a PDF that was sent to Claude natively, for any other model. */
function documentText(d) {
  let t = '';
  try { t = fs.readFileSync(d.textPath, 'utf8'); } catch { return `<document path="${d.path}">(the extracted text is no longer available)</document>`; }
  const cap = 100_000;
  return `<document path="${d.path}">\n${t.length > cap ? `${t.slice(0, cap)}\n… (read the rest from ${d.textPath})` : t}\n</document>`;
}

/** True if s parses as a JSON object (what the API requires for tool-call arguments). */
export function isJsonObject(s) {
  try { const v = JSON.parse(s); return v !== null && typeof v === 'object' && !Array.isArray(v); } catch { return false; }
}

/**
 * The server rejects the whole request if any earlier tool call in the history has
 * invalid JSON arguments (e.g. a reply that was cut off mid-file). Send a cleaned copy.
 */
export function sanitize(messages, { keepReasoning = false, vision = false, maxPictures = MAX_IMAGES_SENT } = {}) {
  // Reasoning goes back only for the current turn's tool loop (after the last user message), and
  // only to models that want it (modelOptions.keepReasoning); fields only the Anthropic client
  // understands never go to OpenAI-compatible servers.
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { lastUser = i; break; }
  // Only the most recent images go as pictures: count how many each message may send, newest first.
  const pictures = new Map();
  let left = maxPictures;
  for (let i = messages.length - 1; i >= 0; i--) {
    const n = messages[i].role === 'user' ? messages[i].images?.length ?? 0 : 0;
    if (n) { pictures.set(i, Math.min(n, left)); left = Math.max(0, left - n); }
  }
  return messages.map((m, i) => {
    // Pasted images are kept as file paths in the history and sent as content parts (or a note
    // when the model can't read images).
    if (m.role === 'user' && (m.images || m.documents)) {
      const { images, documents, ...rest } = m;
      // A PDF sent to Claude as a document: other providers get its extracted text instead.
      let text = m.content;
      for (const d of documents ?? []) text = `${text}\n\n${documentText(d)}`;
      return { ...rest, content: images ? contentWithImages(text, images, { vision, pictures: pictures.get(i) ?? 0 }) : text };
    }
    if (m.role !== 'assistant') return m;
    let out = m;
    if ('reasoning_content' in m || 'anthropic_content' in m || 'reasoning_signature' in m) {
      const { reasoning_content, anthropic_content, reasoning_signature, ...rest } = m;
      out = keepReasoning && i > lastUser && reasoning_content ? { ...rest, reasoning_content } : rest;
    }
    if (!out.tool_calls || out.tool_calls.every((tc) => isJsonObject(tc.function.arguments))) return out;
    return {
      ...out,
      tool_calls: out.tool_calls.map((tc) => (isJsonObject(tc.function.arguments) ? tc : { ...tc, function: { ...tc.function, arguments: '{}' } })),
    };
  });
}

/**
 * Request fields for an effort level (low | medium | high) on this model: the model's own
 * mapping (modelOptions.effort), else OpenAI-style reasoning_effort for providers that take it.
 * Returns null when the model has no effort setting.
 */
export function effortFields(provider, model, effort) {
  if (!effort) return {};
  const mo = provider.modelOptions?.[model] ?? {};
  if (mo.effort) return mo.effort[effort] ?? {};
  if (['openai', 'openrouter', 'groq', 'gemini'].includes(provider.type)) return { reasoning_effort: effort };
  return null;
}

/**
 * Send a chat request and stream the reply.
 * provider: an entry from getProviders(); keys: API keys to try in order (failover on 401/403).
 * Callbacks: onReasoning(text), onContent(text), onToolDelta(name, args), onRetry(seconds, reason), onFirstToken().
 * Resolves to { content, toolCalls, usage, finishReason }.
 */
export async function streamChat(opts) {
  assertMaySend(opts.provider, opts.model);
  if (opts.provider.type === 'anthropic') {
    const { streamAnthropic } = await import('./api-anthropic.js');
    return streamAnthropic({ ...opts, idleMs: opts.idleMs ?? DEFAULT_IDLE_MS, maxTokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS });
  }
  return streamOpenAI(opts);
}

async function streamOpenAI({ provider, keys, model, messages, tools, thinking, effort, maxTokens = DEFAULT_MAX_TOKENS, signal, on = {}, idleMs = DEFAULT_IDLE_MS, busyRetries, settings = {}, rate = {}, vision }) {
  const isNvidia = provider.type === 'nvidia';
  const mo = provider.modelOptions?.[model] ?? {};
  const payload = {
    model,
    messages: sanitize(messages, { keepReasoning: !!mo.keepReasoning, vision: vision ?? supportsVision(provider, model, settings) }),
    [provider.maxTokensParam || 'max_tokens']: maxTokens,
    stream: true,
    ...(provider.streamUsage === false ? {} : { stream_options: { include_usage: true } }),
  };
  // Per-model request settings (provider.modelOptions), following each model's NVIDIA NIM example:
  // temperature, top_p, thinkingKey (chat-template key that switches thinking), chatTemplateKwargs,
  // extraBody, whenThinking / whenNotThinking (body fields added only in that mode), effort
  // ({ low, medium, high } → body fields) and keepReasoning (send reasoning back during tool loops).
  if (!provider.noTemperature) payload.temperature = mo.temperature ?? (thinking ? 0.6 : 0.5);
  if (isNvidia) {
    payload.top_p = mo.top_p ?? 0.95;
    payload.chat_template_kwargs = { [mo.thinkingKey ?? 'enable_thinking']: !!thinking, ...(mo.chatTemplateKwargs ?? {}) };
  }
  if (tools?.length) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
  }
  Object.assign(payload, mo.extraBody ?? {}, (thinking ? mo.whenThinking : mo.whenNotThinking) ?? {}, effortFields(provider, model, effort) ?? {}, provider.extraBody ?? {});

  const keyList = keys?.length ? keys : [provider.apiKey ?? null];
  const state = { keyIdx: 0 };
  const toolNames = new Set((tools ?? []).map((t) => t.function?.name).filter(Boolean));

  // A stream that breaks or goes silent before anything arrived is retried with a fresh request.
  // Once text has been shown it can't be taken back, so a later failure is reported instead.
  for (let streamAttempt = 0; ; streamAttempt++) {
    const idle = idleController(idleMs, signal);
    const t0 = Date.now();
    let progress = { gotFirst: false };
    try {
      const response = await connect({ provider, keyList, state, payload, signal: idle.signal, idle, on, busyRetries, userSignal: signal, rate });
      const out = await consume({ response, provider, idle, on, progress, userSignal: signal });
      const ms = Date.now() - t0;
      const genMs = out.firstAt ? Date.now() - out.firstAt : 0;
      const outTokens = out.usage?.completion_tokens ?? 0;
      let { content, toolCalls } = out;
      let textCalls = false;
      if (!toolCalls.length && provider.modelOptions?.[model]?.textToolCalls !== false) {
        const parsed = parseTextToolCalls(content, toolNames);
        if (parsed.calls.length) { content = parsed.content; toolCalls = parsed.calls; textCalls = true; }
      }
      return {
        content, toolCalls, usage: out.usage, finishReason: out.finishReason, textToolCalls: textCalls,
        reasoning: out.reasoning, keepReasoning: !!mo.keepReasoning,
        cachedTokens: cachedTokensOf(out.usage),
        timing: {
          ms,
          ttftMs: out.firstAt ? out.firstAt - t0 : null,
          tokensPerSec: outTokens && genMs > 250 ? Math.round((outTokens / genMs) * 10_000) / 10 : null,
          streamRetries: streamAttempt,
        },
      };
    } catch (err) {
      idle.clear();
      if (signal?.aborted) {
        const e = abortError();
        e.partial = progress.content ?? '';
        throw e;
      }
      if (isAbort(err) && !idle.fired) throw abortError();
      const broken = idle.fired || err.streamBroken;
      if (!broken) throw err;
      const why = idle.fired ? `no data from ${provider.name} for ${Math.round(idleMs / 1000)}s` : `stream from ${provider.name} broke (${err.message})`;
      if (progress.gotFirst || streamAttempt >= STREAM_RETRIES) {
        const e = new Error(progress.gotFirst ? `${why} partway through the reply` : `${why}; gave up after ${streamAttempt + 1} attempts`);
        e.status = 0;
        e.partial = progress.content ?? '';
        throw e;
      }
      const waitS = Math.min(2 ** (streamAttempt + 1), 10);
      on.onRetry?.(waitS, idle.fired ? 'stream stalled' : 'stream interrupted');
      await sleep(waitS * 1000, signal);
    } finally {
      idle.clear();
    }
  }
}

/** Default: give up on a stream after this long without a single byte (HIERIES_STREAM_IDLE_MS overrides). */
export const DEFAULT_IDLE_MS = Number(process.env.HIERIES_STREAM_IDLE_MS) || 120_000;
const STREAM_RETRIES = 3;

/**
 * An AbortController that fires when nothing arrives for `ms` (call touch() on every chunk), or
 * when the user's signal aborts. `fired` tells the two apart.
 */
function idleController(ms, userSignal) {
  const ac = new AbortController();
  const self = { fired: false, signal: ac.signal, timer: null };
  const onUser = () => ac.abort();
  if (userSignal?.aborted) ac.abort();
  else userSignal?.addEventListener('abort', onUser, { once: true });
  self.touch = () => {
    clearTimeout(self.timer);
    if (ms > 0 && Number.isFinite(ms)) self.timer = setTimeout(() => { self.fired = true; ac.abort(); }, ms);
  };
  self.pause = () => clearTimeout(self.timer); // e.g. while waiting in the rate queue
  self.clear = () => { clearTimeout(self.timer); userSignal?.removeEventListener('abort', onUser); };
  self.touch();
  return self;
}

/** POST the request, retrying rate limits, server errors and refused keys. Resolves to the stream response. */
async function connect({ provider, keyList, state, payload, signal, idle, on, busyRetries, userSignal, rate = {} }) {
  for (let attempt = 0; ; attempt++) {
    const key = keyList[state.keyIdx];
    // Wait for a slot in the shared queue. The stall timer only starts once the request is sent.
    idle.pause?.();
    const arrived = await acquire(provider, key, {
      priority: rate.priority, agentId: rate.agentId, signal: userSignal,
      onWait: (s) => { on.onRateWait?.(s); on.onRetry?.(s, `waiting for the rate limit (${provider.rpm} req/min)`); },
    });
    idle.touch();
    try {
      return await axios.post(base(provider) + '/chat/completions', payload, {
        headers: { ...headersFor(provider, key), Accept: 'text/event-stream' },
        responseType: 'stream',
        signal,
        timeout: 0,
      }).finally(arrived); // the response has started, so the provider has counted the request
    } catch (err) {
      if (isAbort(err)) throw err;
      const status = err.response?.status;
      // A key that isn't allowed this model: try the next NVIDIA key, if there is one.
      if ((status === 401 || status === 403) && state.keyIdx + 1 < keyList.length) {
        await readErrorBody(err);
        state.keyIdx++;
        on.onRetry?.(0, `key refused (HTTP ${status}), trying another ${provider.name} key`);
        attempt--;
        continue;
      }
      const retryable = status === 429 || (status >= 500 && status < 600) || !status;
      // 503/429 mean the hosted model is busy: allow more (capped) retries than for other errors,
      // unless the caller has a fallback model and wants to give up sooner.
      const busy = status === 503 || status === 429;
      const maxAttempts = busy ? busyRetries ?? 7 : Math.min(4, busyRetries ?? 4);
      if (!retryable || attempt >= maxAttempts) {
        const body = await readErrorBody(err);
        const e = new Error(status ? `${provider.name} HTTP ${status}: ${body}` : `Network error reaching ${provider.name} (${base(provider)}): ${err.message}`);
        e.status = status ?? 0;
        throw e;
      }
      const retryAfter = Number(err.response?.headers?.['retry-after']);
      const waitS = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : Math.min(2 ** (attempt + 1), 30);
      await readErrorBody(err); // drain the stream
      on.onRetry?.(waitS, status === 429 ? 'rate limited by server' : status ? `server error ${status}` : 'network error');
      await sleep(waitS * 1000, userSignal);
    }
  }
}

/** Read the SSE stream. Records progress (gotFirst, content) so the caller knows whether a retry is safe. */
async function consume({ response, provider, idle, on, progress, userSignal }) {
  let buffer = '';
  let content = '';
  let reasoningText = '';
  let usage = null;
  let finishReason = null;
  let firstAt = 0;
  const calls = []; // indexed by tool_call.index

  const first = () => { if (!progress.gotFirst) { progress.gotFirst = true; firstAt = Date.now(); on.onFirstToken?.(); } };
  // Esc: end the stream now, whether or not the HTTP client notices the abort mid-body.
  const stopStream = () => { try { response.data?.destroy?.(abortError()); } catch { /* ignore */ } };
  if (userSignal?.aborted) stopStream();
  else userSignal?.addEventListener('abort', stopStream, { once: true });

  try {
    for await (const chunk of response.data) {
      idle.touch();
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const raw of lines) {
        const l = raw.trim();
        if (!l.startsWith('data:')) continue;
        const data = l.slice(5).trim();
        if (data === '[DONE]') continue;

        let json;
        try { json = JSON.parse(data); } catch { continue; }
        if (json.error) {
          const e = new Error(`${provider.name}: ${json.error.message ?? JSON.stringify(json.error)}`);
          e.status = Number(json.error.code) || Number(json.error.status) || undefined;
          e.providerError = true;
          throw e;
        }
        if (json.usage) usage = json.usage;
        const choice = json.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta ?? {};

        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (reasoning) { first(); reasoningText += reasoning; on.onReasoning?.(reasoning); }
        if (delta.content) { first(); content += delta.content; progress.content = content; on.onContent?.(delta.content); }
        for (const tc of delta.tool_calls ?? []) {
          first();
          const slot = (calls[tc.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.function.name += tc.function.name;
          if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
          on.onToolDelta?.(slot.function.name, slot.function.arguments);
        }
      }
    }
  } catch (err) {
    if (userSignal?.aborted || (isAbort(err) && !idle.fired)) throw abortError();
    if (idle.fired || isAbort(err)) throw err;
    // An error event from the provider (json.error) is a real failure, not a broken connection.
    if (err.providerError) throw err;
    err.streamBroken = true;
    throw err;
  } finally {
    userSignal?.removeEventListener('abort', stopStream);
  }

  // The connection closed before the reply finished (no finish_reason, nothing at all): treat as broken.
  if (!progress.gotFirst && !finishReason && !usage) {
    throw Object.assign(new Error('the connection closed before any reply arrived'), { streamBroken: true });
  }

  const toolCalls = calls.filter(Boolean).map((tc, i) => ({ ...tc, id: tc.id || `call_${Date.now()}_${i}` }));
  return { content, toolCalls, usage, finishReason, firstAt, reasoning: reasoningText };
}

/** Input tokens the provider served from its prompt cache, if it says. */
export function cachedTokensOf(usage) {
  if (!usage) return 0;
  return usage.prompt_tokens_details?.cached_tokens   // OpenAI, NIM, Gemini, OpenRouter
    ?? usage.prompt_cache_hit_tokens                   // DeepSeek
    ?? usage.cache_read_input_tokens                   // Anthropic
    ?? 0;
}

/**
 * Some open models (Qwen, Hermes-style templates) sometimes write tool calls into the reply text
 * as <tool_call>{"name": …, "arguments": {…}}</tool_call> instead of using tool_calls. Turn those
 * back into real calls. Only names of tools on offer count, so example text in an answer is left alone.
 * Returns { content (the text without the calls), calls }.
 */
export function parseTextToolCalls(content, toolNames) {
  const calls = [];
  if (!content || !content.includes('<tool_call>') || !toolNames?.size) return { content, calls };
  const re = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g;
  const kept = content.replace(re, (whole, body) => {
    const json = body.replace(/^```(?:json)?\s*|\s*```$/g, '');
    let v;
    try { v = JSON.parse(json); } catch { return whole; }
    const name = v?.name ?? v?.function?.name;
    let args = v?.arguments ?? v?.parameters ?? v?.function?.arguments ?? {};
    if (!toolNames.has(name)) return whole;
    if (typeof args === 'string') { if (!isJsonObject(args)) return whole; } else args = JSON.stringify(args ?? {});
    calls.push({ id: `call_text_${Date.now()}_${calls.length}`, type: 'function', function: { name, arguments: args } });
    return '';
  });
  return calls.length ? { content: kept.trim(), calls } : { content, calls };
}
