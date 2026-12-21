// Conversation compaction: when the history gets close to the model's context window, the
// older part is replaced by a model-written summary so a long task can keep going.
// Used automatically by the agent loop (agent.js) and on demand by /compact.
import fs from 'node:fs';
import { streamChat, fetchModelInfo } from './api.js';
import { keysFor, pinnedContextWindow, resolveTarget } from './providers.js';

// Used when the provider doesn't report the model's context window: every model on this
// platform is treated as having a 1M-token window.
export const FALLBACK_CONTEXT_WINDOW = 1_000_000;
// Compact when the conversation reaches this share of the context window.
export const DEFAULT_COMPACT_THRESHOLD = 0.8;
// Recent messages kept word for word after compacting, as a share of the context window.
const KEEP_RECENT_SHARE = 0.15;
// Each tool result is cut to this many characters in the text the summarizer reads.
const TOOL_RESULT_CHARS = 2_000;

// Images and documents are kept in the history as file paths and only expanded when a request is
// sent (api.js sanitize), so the text of the history says nothing about their size. Count them here.
/** Tokens one image is assumed to cost. Vision models charge ~1-5k for a screenshot; err high. */
export const IMAGE_TOKENS = 3_000;
/** Characters of a document's extracted text that are sent (see documentText in api.js). */
const DOCUMENT_CHARS = 100_000;

function attachmentTokens(m) {
  let n = (m.images?.length ?? 0) * IMAGE_TOKENS;
  for (const d of m.documents ?? []) {
    let size = DOCUMENT_CHARS;
    try { size = Math.min(fs.statSync(d.textPath).size, DOCUMENT_CHARS); } catch { /* assume the cap */ }
    n += Math.round(size / 4);
  }
  // Images already inlined as content parts are counted by their base64 length below, which is far
  // more than they cost: swap that for the per-image figure.
  if (Array.isArray(m.content)) {
    for (const part of m.content) {
      const url = part?.image_url?.url;
      if (typeof url === 'string') n += IMAGE_TOKENS - Math.round(url.length / 4);
    }
  }
  return n;
}

/** Rough token count of a message list (about 4 characters per token, plus images and documents). */
export function estimateTokens(messages) {
  let n = JSON.stringify(messages).length / 4;
  for (const m of messages) if (m && (m.images || m.documents || Array.isArray(m.content))) n += attachmentTokens(m);
  return Math.max(0, Math.round(n));
}

/**
 * How many real tokens one estimated token is for this session's model. Learned from the provider's
 * usage report: it covers what the estimate misses (dense tokenizers on code or non-Latin text,
 * tool schemas, how the model really prices images). 1 until the first reply.
 */
export const tokenRatio = (session) => session.tokenRatio || 1;

/** Learn tokenRatio from a request whose history was estimated at `sentEstimate` and cost `promptTokens`. */
export function calibrate(session, sentEstimate, promptTokens) {
  if (!(sentEstimate > 1000) || !(promptTokens > 0)) return; // too small to say anything
  session.tokenRatio = Math.min(4, Math.max(0.5, promptTokens / sentEstimate));
}

/**
 * The sizes a context-overflow error names, when it names them:
 * { window, prompt } in tokens, either possibly null. Knows vLLM / NVIDIA NIM, OpenAI-style
 * and Anthropic-style messages.
 */
export function overflowSizes(e) {
  const msg = String(e?.message ?? '');
  const num = (re) => { const m = re.exec(msg); return m ? Number(m[1].replace(/[,_]/g, '')) : null; };
  const window =
    num(/maximum model length (?:of |is )?([\d,_]+)/i) ??          // vLLM / NIM: "...the maximum model length of 1048576"
    num(/max_model_len[^\d]{0,20}([\d,_]+)/i) ??
    num(/maximum context length is ([\d,_]+)/i) ??                  // OpenAI / vLLM: "maximum context length is 32768 tokens"
    num(/context window (?:of |is )?([\d,_]+)/i) ??
    num(/>\s*([\d,_]+)\s*maximum/i);                                // Anthropic: "prompt is too long: 210000 tokens > 200000 maximum"
  const prompt =
    num(/prompt \(length ([\d,_]+)\)/i) ??                         // vLLM / NIM: "The decoder prompt (length 1119382)"
    num(/\(([\d,_]+) in the messages/i) ??                          // OpenAI: "(35000 in the messages, 5000 in the completion)"
    num(/too long: ([\d,_]+) tokens/i);
  return { window: window > 0 ? window : null, prompt: prompt > 0 ? prompt : null };
}

/**
 * After a context-overflow error: take the real window and prompt size from the message, so the
 * next check uses true numbers instead of the guess that let the request overflow.
 */
export function learnFromOverflow(session, e, sentEstimate) {
  const { window, prompt } = overflowSizes(e);
  if (window && !session.settings?.contextWindow) session.contextWindow = window;
  if (prompt) {
    session.contextTokens = Math.max(session.contextTokens || 0, prompt);
    if (sentEstimate) calibrate(session, sentEstimate, prompt);
  }
  return { window, prompt };
}

/** The model's context window, asking the provider once if nobody has yet. */
export async function contextWindowOf(session) {
  if (session.contextWindow) return session.contextWindow;
  if (session.settings?.contextWindow) return Number(session.settings.contextWindow);
  const pinned = pinnedContextWindow(session.provider, session.model);
  if (pinned) return (session.contextWindow = pinned);
  if (!session._windowLookedUp) {
    session._windowLookedUp = true;
    const info = await fetchModelInfo(session.provider, session.model);
    session.contextWindow = info?.context_window ?? info?.context_length ?? info?.max_input_tokens ?? null;
    if (session.contextWindow) return session.contextWindow;
  }
  return FALLBACK_CONTEXT_WINDOW;
}

export const autoCompactEnabled = (session) => session.settings?.autoCompact !== false && process.env.HIERIES_AUTO_COMPACT !== '0';

/** How full the context is: the larger of the last reported usage and a calibrated estimate of the history. */
export function currentTokens(session) {
  return Math.max(session.contextTokens || 0, Math.round(estimateTokens(session.messages) * tokenRatio(session)));
}

/**
 * The fill level at which to act: `share` of the window, but never so high that the reply's
 * max_tokens no longer fits (vLLM and OpenAI refuse prompt + max_tokens > window).
 */
function limitFor(session, window, share) {
  const reserve = Math.min(Number(session.maxTokens) || 0, window * 0.5);
  return Math.min(window * share, window - reserve);
}

// ── Clearing old tool output ────────────────────────────────────────────────
// Before the conversation is summarized, the cheap first step is to clear the output of old tool
// calls (file reads, command output, search hits): it is most of the context and is easy to get
// again. Everything is cleared in one go, so the provider's prompt cache is only reset once.
export const DEFAULT_PRUNE_THRESHOLD = 0.5;
/** The most recent tool results are always kept. */
const KEEP_TOOL_RESULTS = 8;
/** Results shorter than this are kept: clearing them saves nothing. */
const PRUNE_MIN_CHARS = 600;
const CLEARED = '[cleared]';

export const pruneEnabled = (session) => session.settings?.pruneToolResults !== false;

/** True when old tool output should be cleared before the next request. */
export async function shouldPrune(session) {
  if (!pruneEnabled(session)) return false;
  const window = await contextWindowOf(session);
  const share = Number(session.settings?.pruneThreshold) || DEFAULT_PRUNE_THRESHOLD;
  return currentTokens(session) >= window * share;
}

/**
 * Replace the content of all but the last `keep` tool results with a short note naming the call,
 * so the model knows what it was and can run it again. Returns the number of characters freed.
 */
export function pruneToolResults(messages, keep = KEEP_TOOL_RESULTS) {
  const calls = new Map();
  for (const m of messages) for (const tc of m.tool_calls ?? []) calls.set(tc.id, tc);
  const toolIdx = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
  let freed = 0;
  for (const i of toolIdx.slice(0, Math.max(0, toolIdx.length - keep))) {
    const m = messages[i];
    const text = String(m.content ?? '');
    if (text.length < PRUNE_MIN_CHARS || text.startsWith(CLEARED)) continue;
    const tc = calls.get(m.tool_call_id);
    let what = tc?.function?.name ?? 'tool';
    try {
      const a = JSON.parse(tc?.function?.arguments || '{}');
      const arg = a.path ?? a.command ?? a.pattern ?? a.url ?? a.query ?? a.description;
      if (arg) what += ` ${String(arg).slice(0, 120)}`;
    } catch { /* keep the bare name */ }
    const note = `${CLEARED} Output of ${what} (${text.length.toLocaleString()} characters) was cleared to save context. Run the tool again if you need it.`;
    messages[i] = { ...m, content: note };
    freed += text.length - note.length;
  }
  return freed;
}

/** True when the conversation is big enough that it should be compacted before the next request. */
export async function shouldCompact(session) {
  if (!autoCompactEnabled(session)) return false;
  if (session.messages.length < 4) return false;
  const window = await contextWindowOf(session);
  const share = Number(session.settings?.autoCompactThreshold) || DEFAULT_COMPACT_THRESHOLD;
  return currentTokens(session) >= limitFor(session, window, share);
}

/**
 * Where the kept, word-for-word tail starts. It never begins with a tool message (those must
 * follow the assistant message that called them), and leaves at least one message to summarize.
 * Returns messages.length when nothing should be kept.
 */
export function splitPoint(messages, keepTokens) {
  let i = messages.length;
  let size = 0;
  for (let j = messages.length - 1; j > 1; j--) {
    size += estimateTokens([messages[j]]);
    if (size > keepTokens) break;
    if (messages[j].role !== 'tool') i = j;
  }
  return i;
}

/** The conversation as plain text for the summarizer (tool output shortened). */
export function transcript(messages, maxChars) {
  const parts = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      const t = String(m.content ?? '');
      parts.push(`[tool result]\n${t.length > TOOL_RESULT_CHARS ? t.slice(0, TOOL_RESULT_CHARS) + `\n… (${t.length - TOOL_RESULT_CHARS} more characters)` : t}`);
      continue;
    }
    let s = `[${m.role}]\n${m.content ?? ''}`;
    for (const tc of m.tool_calls ?? []) {
      const a = String(tc.function?.arguments ?? '');
      s += `\n(called ${tc.function?.name} ${a.length > 600 ? a.slice(0, 600) + '…' : a})`;
    }
    parts.push(s);
  }
  let text = parts.join('\n\n');
  // If even the shortened text is too big, keep the start (the original task) and the most recent part.
  if (text.length > maxChars) {
    const head = Math.floor(maxChars * 0.25);
    text = text.slice(0, head) + '\n\n… (middle of the conversation omitted) …\n\n' + text.slice(text.length - (maxChars - head));
  }
  return text;
}

// The summary request is retried this many times in all, each with a shorter transcript, when the
// summarizer says it is too long. The transcript is never cut below MIN_SUMMARY_CHARS.
const SUMMARY_ATTEMPTS = 4;
const MIN_SUMMARY_CHARS = 20_000;

const targetKey = (t) => `${t.provider?.id ?? t.provider?.name}:${t.model}`;
const isMainModel = (session, t) => t.provider === session.provider && t.model === session.model;

/**
 * The context window of the model that writes the summary. An auxModel may have a smaller window
 * than the main model; it never needs a larger one. Looked up once per model and session.
 */
async function summarizerWindow(session, target, mainWindow) {
  if (isMainModel(session, target)) return mainWindow;
  session._summarizerWindows ??= {};
  const key = targetKey(target);
  if (!(key in session._summarizerWindows)) {
    let w = pinnedContextWindow(target.provider, target.model);
    if (!w) {
      const info = await fetchModelInfo(target.provider, target.model);
      w = info?.context_window ?? info?.context_length ?? info?.max_input_tokens ?? null;
    }
    session._summarizerWindows[key] = Number(w) > 0 ? Number(w) : null;
  }
  return Math.min(mainWindow, session._summarizerWindows[key] ?? mainWindow);
}

/** Keep the window a summarizer's overflow error named, for the next compaction. */
function rememberSummarizerWindow(session, target, real) {
  if (isMainModel(session, target)) {
    if (!session.settings?.contextWindow) session.contextWindow = real;
  } else {
    (session._summarizerWindows ??= {})[targetKey(target)] = real;
  }
}

const SUMMARY_PROMPT = `You are compacting a long coding-assistant conversation so the work can continue in a fresh context.
Write a summary that lets the assistant carry on seamlessly without the original messages. Include:
1. The user's requests and goals, in their own words where it matters (quote key instructions).
2. What has been done so far: files created or changed (with paths) and what changed in them, commands run and their outcome.
3. Important facts learned: project structure, decisions made, errors hit and how they were fixed.
4. The current state: what is finished, what is in progress, and the exact next steps still to do.
Be specific (paths, function names, values). Do not include pleasantries. Do not call tools.`;

/**
 * Replace the older part of session.messages with a summary.
 * opts: { signal, instructions, emit, resume, pause }. Returns { before, after } token estimates,
 * or null if there was nothing to compact. Throws if the summary request fails.
 */
export async function compactHistory(session, { signal, instructions = '', emit = () => {}, resume, pause } = {}) {
  const msgs = session.messages;
  const system = msgs[0]?.role === 'system' ? msgs[0] : null;
  const body = system ? msgs.slice(1) : msgs.slice();
  if (body.length < 2) return null;

  const window = await contextWindowOf(session);
  const before = currentTokens(session);
  const cut = splitPoint([system ?? { role: 'system', content: '' }, ...body], Math.floor(window * KEEP_RECENT_SHARE)) - 1;
  const older = body.slice(0, cut);
  const recent = body.slice(cut);
  if (!older.length) return null;

  const todos = session.todos?.length
    ? `\n\nCurrent task list:\n${session.todos.map((t) => `- [${t.status}] ${t.content}`).join('\n')}`
    : '';
  const extra = instructions ? `\n\nAlso follow these instructions for the summary: ${instructions}` : '';
  // A cheaper auxModel writes the summary when one is set; otherwise the main model does.
  const aux = resolveTarget(session.settings?.auxModel, session.providers, session.settings);
  const target = aux && !aux.error ? aux : { provider: session.provider, model: session.model, maxTokens: session.maxTokens };
  // Leave room for the summary itself: give the summarizer about half its window (in real tokens:
  // a dense tokenizer fits fewer characters per token, so the cut scales with tokenRatio).
  const sumWindow = await summarizerWindow(session, target, window);
  let maxChars = Math.max(MIN_SUMMARY_CHARS, Math.floor((sumWindow * 2) / tokenRatio(session)));
  resume?.('Compacting conversation');
  let reply;
  try {
    for (let attempt = 1; ; attempt++) {
      const text = transcript(older, maxChars);
      try {
        reply = await streamChat({
          provider: target.provider,
          keys: keysFor(target.provider, session.providers, session.settings),
          model: target.model,
          messages: [
            { role: 'system', content: SUMMARY_PROMPT },
            { role: 'user', content: `<conversation>\n${text}\n</conversation>${todos}${extra}\n\nWrite the summary now.` },
          ],
          thinking: false,
          maxTokens: Math.min(target.maxTokens || 8192, 8192),
          signal,
        });
        break;
      } catch (e) {
        // The summary request is itself too long (the window was a guess, the summarizer is a smaller
        // auxModel, or its tokenizer is denser): cut the transcript to fit and try again, rather than
        // giving up and leaving the conversation to overflow.
        if (!isContextOverflow(e) || attempt >= SUMMARY_ATTEMPTS || text.length <= MIN_SUMMARY_CHARS) throw e;
        const { window: real, prompt } = overflowSizes(e);
        if (real) rememberSummarizerWindow(session, target, real);
        // Aim for half the real window; without sizes in the error, halve.
        const scale = real && prompt ? (real * 0.5) / prompt : 0.5;
        maxChars = Math.max(MIN_SUMMARY_CHARS, Math.floor(text.length * Math.min(scale, 0.5)));
        emit({ type: 'notice', level: 'info', text: `The summary request was too long for ${target.model}; retrying with a shorter transcript (~${Math.round(maxChars / 1000)}k characters).` });
      }
    }
  } finally {
    pause?.();
  }
  const summary = String(reply.content || '').trim();
  if (!summary) throw new Error('the model returned an empty summary');

  const note = `This conversation was compacted to save context. Summary of everything before this point:\n\n<summary>\n${summary}\n</summary>${todos}\n\nContinue the work from where it left off.`;
  let next;
  if (recent[0]?.role === 'user') {
    // Avoid two user messages in a row: fold the summary into the kept user message.
    next = [{ ...recent[0], content: `${note}\n\n---\n\n${recent[0].content}` }, ...recent.slice(1)];
  } else {
    next = [{ role: 'user', content: note }, ...recent];
  }
  session.messages = system ? [system, ...next] : next;
  session.contextTokens = estimateTokens(session.messages);
  session.compactions = (session.compactions || 0) + 1;
  emit({ type: 'compacted', before, after: session.contextTokens });
  return { before, after: session.contextTokens };
}

/** True if a request failed because the prompt didn't fit in the model's context window. */
export const isContextOverflow = (e) =>
  /context[_ ]length|context window|maximum context|maximum model length|max_model_len|longer than the maximum|too many tokens|prompt is too long|input is too long|reduce the length|max_tokens.*exceed|tokens? exceed/i.test(String(e?.message ?? ''));
