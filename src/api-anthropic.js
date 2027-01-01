// Native Anthropic client (Messages API through the official @anthropic-ai/sdk), used for the
// "anthropic" provider instead of the OpenAI-compatible endpoint. What it adds over that endpoint:
//   - prompt caching: a cache breakpoint on the system prompt (caches tools + system) and
//     automatic caching of the conversation (top-level cache_control);
//   - adaptive thinking with the reasoning shown when /think is on, and thinking blocks passed back
//     unchanged on the next request (the model needs them during a tool loop);
//   - server-side clearing of old tool results instead of editing the history (current models
//     check that earlier turns weren't edited), and drop_block instead of a 400 if they were;
//   - server-side refusal fallbacks on the models that support them;
//   - effort (output_config.effort) for /effort.
// It returns the same shape as api.js streamChat, so the agent loop doesn't know the difference.
// The rest of the app keeps OpenAI-style messages; they are converted here.
import fs from 'node:fs';
import { dataUrl } from './attachments.js';
import { MAX_IMAGES_SENT } from './images.js';
import { acquire } from './ratelimit.js';

let sdk;
async function loadSdk() {
  if (!sdk) {
    try { sdk = (await import('@anthropic-ai/sdk')).default; } catch (e) {
      throw Object.assign(new Error(`The Anthropic provider needs the @anthropic-ai/sdk package (${e.message}). Reinstall HieriesChat, or run "npm i @anthropic-ai/sdk" in its folder.`), { status: 0, fatal: true });
    }
  }
  return sdk;
}

/** The SDK wants the API root, without the /v1 the OpenAI-style base URLs carry. */
const rootUrl = (provider) => provider.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');

async function clientFor(provider, key, opts = {}) {
  const Anthropic = await loadSdk();
  return new Anthropic({ apiKey: key ?? provider.apiKey, baseURL: rootUrl(provider), ...opts });
}

const BETAS = {
  // Lets a request say what to do with a thinking block whose conversation changed (drop it).
  binding: 'thinking-binding-controls-2026-08-01',
  // Server-side clearing of old tool results (not an edit of the history we send).
  context: 'context-management-2025-06-27',
  // On a safety refusal, re-run the request on a suitable fallback model.
  fallback: 'server-side-fallback-2026-07-01',
};

/** Models with adaptive thinking, the thinking-binding check and server-side fallbacks. */
const CURRENT = /^claude-(opus-5|sonnet-5-5|fable-5|mythos-5|haiku-5-5)/;
const FALLBACKS = /^claude-(opus-5|sonnet-5-5|fable-5)/;

/** Model list in the shape listModels() returns ({ id, context_window, … }). */
export async function listAnthropicModels(provider, key, { limit } = {}) {
  const client = await clientFor(provider, key, { maxRetries: 1, timeout: 15_000 });
  const out = [];
  try {
    for await (const m of client.models.list(limit ? { limit } : {})) {
      out.push({ ...m, context_window: m.max_input_tokens ?? null, owned_by: 'anthropic' });
      if (limit && out.length >= limit) break;
    }
  } catch (e) {
    // Login reads e.response.status (401/403 = refused key), like the axios errors elsewhere.
    throw Object.assign(new Error(e.message), { status: e.status ?? 0, response: { status: e.status } });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

// ── Conversion ──────────────────────────────────────────────────────────────

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : String(c ?? ''));
const parseArgs = (s) => { try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };

/**
 * OpenAI-style history → { system, messages } for the Messages API. Assistant turns this client
 * produced carry their original content blocks (anthropic_content) and are sent back unchanged,
 * thinking blocks included; others are rebuilt from content + tool_calls. Consecutive tool
 * results go into one user message, as the API expects for parallel tool calls.
 */
export function toAnthropic(messages) {
  const system = [];
  const out = [];
  let pendingResults = null;
  const flush = () => { if (pendingResults) { out.push({ role: 'user', content: pendingResults }); pendingResults = null; } };
  // Only the most recent images go as pictures (see images.js); older ones are named in a note.
  let pictureBudget = MAX_IMAGES_SENT;
  const pictures = new Map();
  for (let i = messages.length - 1; i >= 0; i--) {
    const n = messages[i].role === 'user' ? messages[i].images?.length ?? 0 : 0;
    if (n) { pictures.set(messages[i], Math.min(n, pictureBudget)); pictureBudget = Math.max(0, pictureBudget - n); }
  }
  for (const m of messages) {
    if (m.role === 'system') {
      if (!out.length) { system.push(textOf(m.content)); continue; }
      flush();
      out.push({ role: 'user', content: [{ type: 'text', text: `<system-note>\n${textOf(m.content)}\n</system-note>` }] });
      continue;
    }
    if (m.role === 'tool') {
      (pendingResults ??= []).push({ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) || '(no output)' });
      continue;
    }
    flush();
    if (m.role === 'user') {
      const blocks = [{ type: 'text', text: textOf(m.content) || '(empty message)' }];
      for (const doc of m.documents ?? []) {
        let data = null;
        try { data = fs.readFileSync(doc.path).toString('base64'); } catch { /* gone */ }
        if (data) blocks.push({ type: 'document', source: { type: 'base64', media_type: doc.mime ?? 'application/pdf', data } });
        else blocks[0].text += `\n\n[document no longer available: ${doc.path}]`;
      }
      const firstPicture = (m.images?.length ?? 0) - (pictures.get(m) ?? 0);
      for (const [k, img] of (m.images ?? []).entries()) {
        if (k < firstPicture) { blocks[0].text += `\n\n[earlier image ${img.path} is not sent again to keep the request small]`; continue; }
        const url = dataUrl(img);
        const match = url && /^data:([^;]+);base64,(.*)$/s.exec(url);
        if (match) blocks.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
        else blocks[0].text += `\n\n[image no longer available: ${img.path}]`;
      }
      out.push({ role: 'user', content: blocks });
    } else if (m.role === 'assistant') {
      if (Array.isArray(m.anthropic_content) && m.anthropic_content.length) {
        out.push({ role: 'assistant', content: m.anthropic_content });
        continue;
      }
      const blocks = [];
      if (textOf(m.content).trim()) blocks.push({ type: 'text', text: textOf(m.content) });
      for (const tc of m.tool_calls ?? []) blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: parseArgs(tc.function.arguments) });
      if (!blocks.length) blocks.push({ type: 'text', text: '(no reply)' });
      out.push({ role: 'assistant', content: blocks });
    }
  }
  flush();
  return { system: system.join('\n\n'), messages: out };
}

/** OpenAI-style tool schemas → Anthropic tools (arguments stream as they are written). */
export const toAnthropicTools = (tools = []) => tools.map((t) => ({
  name: t.function.name,
  description: t.function.description,
  input_schema: t.function.parameters ?? { type: 'object', properties: {} },
  eager_input_streaming: true,
}));

/** The request body for one call. Exported for tests. */
export function buildRequest({ model, messages, tools, thinking, effort, maxTokens, settings = {} }) {
  const { system, messages: msgs } = toAnthropic(messages);
  const current = CURRENT.test(model);
  const betas = [];
  const body = { model, max_tokens: maxTokens, messages: msgs, cache_control: { type: 'ephemeral' } };
  if (system) body.system = [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
  if (tools?.length) body.tools = toAnthropicTools(tools);
  if (current) {
    // Thinking can't be switched off on current models; /think decides whether it is shown.
    body.thinking = { type: 'adaptive', ...(thinking ? { display: 'summarized' } : {}), block_binding: { prefix_mismatch_behavior: 'drop_block' } };
    betas.push(BETAS.binding);
    if (tools?.length && settings.pruneToolResults !== false) {
      body.context_management = { edits: [{ type: 'clear_tool_uses_20250919' }] };
      betas.push(BETAS.context);
    }
    if (FALLBACKS.test(model) && settings.anthropicFallbacks !== false) {
      body.fallbacks = 'default';
      betas.push(BETAS.fallback);
    }
  }
  if (effort) body.output_config = { effort };
  return { body, betas };
}

// ── Streaming ───────────────────────────────────────────────────────────────

const STOP = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls', pause_turn: 'stop', refusal: 'refusal' };

/** Anthropic usage → the OpenAI-style usage the rest of the app reads. */
export function toUsage(u) {
  if (!u) return null;
  const cached = u.cache_read_input_tokens ?? 0;
  const created = u.cache_creation_input_tokens ?? 0;
  return {
    prompt_tokens: (u.input_tokens ?? 0) + cached + created,
    completion_tokens: u.output_tokens ?? 0,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: created,
  };
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
});

/** Same contract as api.js streamChat. */
export async function streamAnthropic({ provider, keys, model, messages, tools, thinking, effort, maxTokens, signal, on = {}, idleMs, busyRetries, settings, rate = {} }) {
  const { body, betas } = buildRequest({ model, messages, tools, thinking, effort, maxTokens, settings });
  const keyList = keys?.length ? keys : [provider.apiKey ?? null];
  // The SDK retries 429/5xx/connection errors itself (with Retry-After). With a requests-per-minute
  // limit, every attempt must take a slot in the shared queue, so the retries are done here instead.
  const maxRetries = busyRetries ?? 4;
  const limited = !!provider.rpm;
  let serverRetries = 0;

  for (let attempt = 0; ; attempt++) {
    const inner = new AbortController();
    let idleFired = false;
    let timer;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => { idleFired = true; inner.abort(); }, idleMs); };
    const onUser = () => inner.abort();
    signal?.addEventListener('abort', onUser, { once: true });
    const progress = { gotFirst: false, content: '' };
    const t0 = Date.now();
    let arrived = () => {};
    try {
      if (limited) {
        arrived = await acquire(provider, keyList[0], {
          priority: rate.priority, agentId: rate.agentId, signal,
          onWait: (s) => { on.onRateWait?.(s); on.onRetry?.(s, `waiting for the rate limit (${provider.rpm} req/min)`); },
        });
      }
      touch();
      const client = await clientFor(provider, keyList[0], { maxRetries: limited ? 0 : maxRetries, timeout: 60 * 60_000 });
      const stream = client.beta.messages.stream({ ...body, ...(betas.length ? { betas } : {}) }, { signal: inner.signal });
      stream.once('connect', arrived); // the response has started, so the provider has counted the request
      const r = await consume(stream, { on, touch, progress });
      const ms = Date.now() - t0;
      const genMs = r.firstAt ? Date.now() - r.firstAt : 0;
      const usage = toUsage(r.usage);
      return {
        content: r.content, toolCalls: r.toolCalls, usage, finishReason: r.finishReason,
        reasoning: r.reasoning, keepReasoning: false, anthropicContent: r.blocks, refusal: r.refusal,
        cachedTokens: usage?.cache_read_input_tokens ?? 0,
        timing: {
          ms, ttftMs: r.firstAt ? r.firstAt - t0 : null,
          tokensPerSec: usage?.completion_tokens && genMs > 250 ? Math.round((usage.completion_tokens / genMs) * 10_000) / 10 : null,
          streamRetries: attempt,
        },
      };
    } catch (err) {
      arrived(); // failed before the response started
      if (signal?.aborted) { const e = abortError(); e.partial = progress.content; throw e; }
      if (err.fatal) throw err;
      const stalled = idleFired;
      const broken = stalled || (err.status == null && !progress.gotFirst && /connection|socket|terminated|premature|ECONNRESET/i.test(String(err.message)));
      const retryable = err.status === 429 || err.status === 529 || (err.status >= 500 && err.status < 600) || (err.status == null && !stalled);
      if (limited && !stalled && retryable && !progress.gotFirst && serverRetries < maxRetries) {
        const after = Number(err.headers?.['retry-after'] ?? err.headers?.get?.('retry-after'));
        const waitS = Number.isFinite(after) && after > 0 ? after : Math.min(2 ** (serverRetries + 1), 30);
        serverRetries++;
        on.onRetry?.(waitS, err.status === 429 ? 'rate limited by server' : err.status ? `server error ${err.status}` : 'network error');
        await sleep(waitS * 1000, signal);
        continue;
      }
      if (broken && !progress.gotFirst && attempt < 3) {
        const waitS = Math.min(2 ** (attempt + 1), 10);
        on.onRetry?.(waitS, stalled ? 'stream stalled' : 'stream interrupted');
        await sleep(waitS * 1000, signal);
        continue;
      }
      const e = new Error(stalled ? `no data from ${provider.name} for ${Math.round(idleMs / 1000)}s${progress.gotFirst ? ' partway through the reply' : ''}`
        : err.status ? `${provider.name} HTTP ${err.status}: ${err.message}` : `${provider.name}: ${err.message}`);
      e.status = err.status ?? 0;
      e.partial = progress.content;
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onUser);
    }
  }
}

/** Read the event stream: show text and reasoning as it arrives, collect the blocks. */
async function consume(stream, { on, touch, progress }) {
  const blocks = [];       // content blocks as sent back next time
  const argText = [];      // raw tool-input JSON per block index
  let usage = null;
  let stop = null;
  let firstAt = 0;
  let reasoning = '';
  const first = () => { if (!progress.gotFirst) { progress.gotFirst = true; firstAt = Date.now(); on.onFirstToken?.(); } };

  for await (const ev of stream) {
    touch();
    switch (ev.type) {
      case 'message_start':
        usage = { ...ev.message?.usage };
        break;
      case 'content_block_start': {
        const b = { ...ev.content_block };
        if (b.type === 'tool_use') { b.input = {}; argText[ev.index] = ''; first(); on.onToolDelta?.(b.name, ''); }
        if (b.type === 'text') b.text = b.text ?? '';
        if (b.type === 'thinking') b.thinking = b.thinking ?? '';
        blocks[ev.index] = b;
        break;
      }
      case 'content_block_delta': {
        const b = blocks[ev.index];
        const d = ev.delta ?? {};
        if (!b) break;
        if (d.type === 'text_delta') { first(); b.text += d.text; progress.content += d.text; on.onContent?.(d.text); }
        else if (d.type === 'thinking_delta') { first(); b.thinking += d.thinking; reasoning += d.thinking; on.onReasoning?.(d.thinking); }
        else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature;
        else if (d.type === 'input_json_delta') { argText[ev.index] += d.partial_json; on.onToolDelta?.(b.name, argText[ev.index]); }
        break;
      }
      case 'message_delta':
        if (ev.delta?.stop_reason) stop = ev.delta.stop_reason;
        if (ev.usage) usage = { ...usage, ...Object.fromEntries(Object.entries(ev.usage).filter(([, v]) => v != null)) };
        break;
      default:
        break;
    }
  }

  const toolCalls = [];
  blocks.forEach((b, i) => {
    if (b?.type !== 'tool_use') return;
    const raw = argText[i] || '{}';
    // With eager input streaming the JSON isn't checked by the server: the agent loop reports
    // invalid arguments to the model, so keep the raw text for it to parse.
    try { b.input = JSON.parse(raw); } catch { b.input = {}; }
    toolCalls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: raw } });
  });
  const content = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('');
  return {
    blocks: blocks.filter(Boolean), content, toolCalls, usage, firstAt, reasoning,
    finishReason: STOP[stop] ?? stop ?? 'stop', refusal: stop === 'refusal',
  };
}
