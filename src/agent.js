// The agent loop: ask the model, run any tools it calls, feed results back, repeat.
// It prints nothing itself. Everything that happens is reported through io.emit(event), so the
// same loop drives the interactive terminal (render.js), print/JSON mode (print.js) and the SDK.
//
// Events:
//   { type: 'request_start', step }               a model request is starting
//   { type: 'thinking_delta', text }              reasoning text (only when thinking is on)
//   { type: 'text_delta', text }                  answer text
//   { type: 'tool_delta', name, path, chars }     a tool call is being streamed
//   { type: 'reply_end' }                         the streamed reply is over (or was aborted)
//   { type: 'assistant', content, tool_calls, usage, finishReason }
//   { type: 'tool_use', id, name, input }
//   { type: 'tool_result', id, name, summary, isError, content, display? }
//                                                 display: structured data for a front end (tools.js)
//   { type: 'retry', seconds, reason }
//   { type: 'notice', level: 'info'|'warn'|'error', text }
//   { type: 'compacted', before, after }          older history was replaced by a summary
//   { type: 'mode', mode }                        the permission mode changed (a plan was approved)
//   { type: 'agent_start', id, rank, agentType, description, parentId, files, access, model, prompt }
//                                                 a Cavalry general or Infantry soldier was sent (forces.js)
//   { type: 'agent_status', id, state, step, requests }
//                                                 state: queued | working | waiting_for_rate |
//                                                 waiting_for_approval | done | failed | stopped
//   { type: 'agent_end', id, state, report, changedFiles, stats }
// Events that happen inside an agent carry agent: { id, rank, parentId }; events without it are the
// main session's own.
import path from 'node:path';
import { streamChat, isAbort, DEFAULT_IDLE_MS } from './api.js';
import { enabledToolSchemas, runTool, runCheckCommand, describeCall, LABELS } from './tools.js';
import { mcpSchemas, mcpCall } from './mcp.js';
import { keysFor, resolveTarget, replyLimit } from './providers.js';
import { runHooks } from './hooks.js';
import { WRITE_TOOLS, decide } from './permissions.js';
import { deriveVerifyCommand } from './snapshot.js';
import { shouldCompact, compactHistory, isContextOverflow, shouldPrune, pruneToolResults, estimateTokens, calibrate, learnFromOverflow } from './compact.js';
import { triage, turnSettings } from './triage.js';
import { beginTurn, endTurn } from './checkpoint.js';
import { deploy, resetTurnCount } from './forces.js';
import { agentKeys } from './keys.js';
import { createStuckDetector } from './stuck.js';
import { supportsVision } from './attachments.js';
import { prepareImages, imagesOf } from './images.js';
import { describeImages, visionTarget } from './vision.js';

export { replyLimit };

// No limit on model requests per turn by default: the agent works until the task is done
// (Esc / Ctrl+C interrupts). --max-turns <n> or "maxTurns" in settings sets a cap.
export const DEFAULT_MAX_STEPS = Infinity;

// What each permission mode means for the model. The mode is NOT part of the system prompt: it is
// told to the model in a note on the user's message whenever it changes, so the system prompt and
// tool list stay the same for the whole conversation and the provider's prompt cache keeps working.
export const MODE_LINE = {
  auto: 'Permission mode: Auto. Reads, edits inside the project, web access and safe commands run without asking; risky commands (deleting, pushing, installing globally, anything outside the project) ask the user first. .env files are off limits.',
  manual: 'Permission mode: Manual. The user approves every action, reads included, so batch your work and avoid needless tool calls. .env files are off limits.',
  plan: 'Permission mode: Plan. You are only planning: explore with read-only tools (read_file, list_dir, search, web_search, web_fetch, task, read-only commands such as git status/diff/log) and do NOT create, edit or move files or run commands that change anything; those calls are refused. .env files are off limits. ' +
    'Investigate until you know exactly what to change. If something important is unclear, ask with the ask_user tool (never in plain text) BEFORE calling exit_plan_mode. Then call exit_plan_mode with a concise Markdown plan: a # title, the goal, the files to change and how, the ordered steps, and how you will verify the result. ' +
    'Never ask "shall I proceed?" in plain text: exit_plan_mode is how the user approves. When they approve, the mode switches and you implement the plan.',
  ultracode: 'Permission mode: UltraCode. Nothing asks for approval and paths outside the project and .env files are allowed. You are fully responsible: double-check destructive actions (deleting, force-pushing, dropping data) before running them, and never expose secrets you read.',
};

/** The note that tells the model which mode is on. */
export const modeNote = (mode) => `<system-note>\n${MODE_LINE[mode] ?? MODE_LINE.auto}\n</system-note>`;

/**
 * How a senior engineer decides: shared by the full and compact prompts. Short on purpose (small
 * models do worse with long rule lists); the details live in skills (debugging, frontend-design).
 */
export const JUDGMENT = `How to work (like a senior engineer):
- Understand before changing: read the code around what you touch (callers and callees) and do it the way this project already does it (naming, layout, error handling, tests).
- Make the smallest change that fully solves the task. Don't refactor, reformat or "improve" nearby code unless asked; mention it instead.
- Decide small unknowns yourself and say what you assumed. Ask (ask_user) only when a wrong guess would be expensive or hard to undo. If the request rests on a wrong belief, explain instead of changing code.
- Fix causes, not symptoms. For anything broken, load the debugging skill: reproduce first, one hypothesis at a time.
- If the same approach fails twice, stop, re-read the evidence and try a different idea.
- Prove it works: run the tests, type-check, build or the page after a change. "Should work" is not done.
- For UI work, load the frontend-design skill and check how it renders.
- In your summary, say what you verified, what you didn't and what you assumed. Never claim a check you didn't run.`;

/** Below this many output tokens per reply, the model is told to write big files in parts. */
const SMALL_OUTPUT = 16_000;

/**
 * The system prompt. opts: { maxTokens (reply limit, decides the "write big files in parts" rule),
 * style: 'full' | 'compact' (shorter rules for small models) }. Mode-independent (see MODE_LINE).
 */
export function systemPrompt(cwd, opts = {}) {
  if (typeof opts === 'string') opts = {}; // old call style systemPrompt(cwd, mode)
  const os = process.platform === 'win32' ? 'Windows (shell: PowerShell; if it says running scripts is disabled for npm, npx or pnpm, use npm.cmd, npx.cmd or pnpm.cmd)' : process.platform;
  const chunking = !opts.maxTokens || opts.maxTokens < SMALL_OUTPUT;
  const head = `You are HieriesChat, an interactive CLI coding assistant running in the user's terminal.

Environment:
- Working directory (project root): ${cwd}
- OS: ${os}
- Date: ${new Date().toISOString().slice(0, 10)}
`;
  if (opts.style === 'compact') {
    return head + `
Use the tools to work on the project. Rules:
- Look before you act: read a file before editing it; don't guess about code you haven't seen.
- Change files with edit_file (exact old_text, or several edits in one call); create files with write_file.${chunking ? '\n- Replies are short: write files over ~250 lines in parts (write_file, then append_file).' : ''}
- Call tools that don't depend on each other in the same reply.
- Delegate big or separable work: send_infantry (one task; access "read" to explore, "write" with the files it owns), send_cavalry (a large objective). Do small edits yourself.
- For tasks with 3+ steps, keep a list with todo_write.
- When a real choice or missing requirement blocks you (approach, library, scope), ask with ask_user (1-4 multiple-choice questions; the user can also type their own answer) instead of asking in plain text, and wait for the answer. Don't ask what you can find out yourself, and don't add an "Other" option.
- The permission mode is given in a <system-note>; follow the latest one. If the user denies an action, respect it.
- Paths are relative to the project root.
- Small, clear changes (a colour, a label, a value): make the edit directly, no plan.
- Be brief. When done, say in one or two sentences what you did.

${JUDGMENT}`;
  }
  return head + `
You can use tools to read, search, create and edit files, run shell commands, fetch web pages, search the web, track tasks, load skills, and start read-only sub-agents.
Rules:
- Use tools to look at the project instead of guessing. Read a file before editing it.
- Prefer edit_file for changes to existing files (use its edits list for several changes to one file); use write_file for new files.${chunking ? '\n- Your output per reply is limited. For a file longer than about 250 lines, write_file the first part, then add the rest with append_file in later calls.' : ''}
- When tool calls don't depend on each other (reading several files, several searches), make them all in the same reply: they run at the same time.
- Delegate when it helps: for a broad question that would take many reads, send a read-only Infantry scout (send_infantry, access "read"); for independent pieces of a change, send Infantry with access "write" and the files each one owns; for a large multi-part objective, send a Cavalry general (send_cavalry). Agents return only a report, keeping your context small. Do small or tightly connected edits yourself.
- When building something with several files (e.g. index.html, styles.css, script.js), create every file the others reference.
- Project structure matters to this user. Before creating files in an existing project, look at its layout (list_dir with depth 3) and put new code where code of the same kind already lives, using the same naming style. Keep layers separate: thin routes/pages, input handling in controllers or route handlers, domain logic in services, queries in repositories or the ORM client, types per feature. Use kebab-case file names unless the project already uses another convention. Load the project-architecture skill when creating a project or adding folders.
- When asked to improve, refactor, clean up, organize or restructure existing work, load the project-architecture skill and follow its restructure playbook: survey the whole tree first, list concrete problems with paths, then actually make the changes (move_file for moves, then fix every import it reports), remove verified duplicates and leftovers, run the type-check/build/tests, and update HIERIES.md to match. Don't stop at suggestions or cosmetic edits.
- For a task with 3 or more steps, plan it with todo_write first and keep the list up to date as you work.
- Use web_search and web_fetch for documentation or facts you aren't sure about; don't invent APIs.
- The permission mode is given in a <system-note> on the user's messages; follow the most recent one. If the user denies an action, respect it.
- Paths are relative to the project root.
- Keep answers short and direct. Use Markdown sparingly (short lists, \`code\`, fenced code blocks).
- Match the effort to the task. For a small, clear change (a colour, a label, a value, a rename in one file), find the spot, make the edit and stop: no plan, no todo list, no exploring beyond what the edit needs.
- When the task is done, give a one or two sentence summary of what you did.

${JUDGMENT}`;
}

/** Errors worth switching to the fallback model for: busy, down, unreachable, stalled or not allowed. */
export const fallbackWorthy = (e) => {
  const s = e?.status;
  return s === 0 || s === 429 || s === 401 || s === 403 || s === 404 || (s >= 500 && s < 600);
};

/** Add one reply's numbers to a stats object (a turn's, or the session's running totals). */
export function addUsage(t, reply) {
  t.requests = (t.requests ?? 0) + 1;
  t.inTokens = (t.inTokens ?? 0) + (reply.usage?.prompt_tokens ?? 0);
  t.outTokens = (t.outTokens ?? 0) + (reply.usage?.completion_tokens ?? 0);
  t.cachedTokens = (t.cachedTokens ?? 0) + (reply.cachedTokens ?? 0);
  const tm = reply.timing ?? {};
  if (tm.ttftMs != null) { t.ttftSum = (t.ttftSum ?? 0) + tm.ttftMs; t.ttftCount = (t.ttftCount ?? 0) + 1; }
  if (tm.tokensPerSec != null) { t.tpsSum = (t.tpsSum ?? 0) + tm.tokensPerSec; t.tpsCount = (t.tpsCount ?? 0) + 1; }
  if (reply.textToolCalls) t.textToolCalls = (t.textToolCalls ?? 0) + 1;
  return t;
}

/** Averages for display and JSON output. */
export const avgTtftMs = (t) => (t.ttftCount ? Math.round(t.ttftSum / t.ttftCount) : null);
export const avgTokensPerSec = (t) => (t.tpsCount ? Math.round((t.tpsSum / t.tpsCount) * 10) / 10 : null);

const hookCtx = (session, names) => ({ settings: session.settings, cwd: session.cwd, sessionId: session.id, names });
const NO_HOOKS = { blocked: false, warnings: [], messages: [], context: [] };
/** Sub-agents don't run the user's hooks: those are about the user's own conversation. */
const hooks = (session, event, payload, names) => (session.isSubagent ? NO_HOOKS : runHooks(event, payload, hookCtx(session, names)));

/** Tools that only read, and so may run at the same time when one reply asks for several. */
const PARALLEL_TOOLS = new Set(['read_file', 'list_dir', 'search', 'web_fetch', 'web_search', 'task', 'send_cavalry', 'send_infantry']);

/**
 * Run one user turn. Mutates `session.messages`.
 * io: { emit(event), ask(question) → Promise<string> (interactive only), pause(), resume(label),
 *       request(req) → Promise<{ choice, feedback }> (a front end that answers permission_request /
 *       plan_request itself; see tools.js permissionRequest and planRequest) }
 * Returns stats { requests, inTokens, outTokens, cachedTokens, retries, fallback, ms, interrupted, blocked, result }.
 */
export async function runTurn(session, userInput, io = {}, signal = new AbortController().signal) {
  // userInput: the message text, or { text, images: [{ path, mime }] } for a message with pictures.
  const userText = typeof userInput === 'string' ? userInput : String(userInput?.text ?? '');
  const images = typeof userInput === 'object' && Array.isArray(userInput?.images) && userInput.images.length ? userInput.images : null;
  // PDFs Claude reads natively: [{ path, mime, textPath }] (see files.js nativePdf).
  const documents = typeof userInput === 'object' && Array.isArray(userInput?.documents) && userInput.documents.length ? userInput.documents : null;
  const emit = io.emit ?? (() => {});
  const stats = { requests: 0, inTokens: 0, outTokens: 0, cachedTokens: 0, retries: 0, fallback: null, ms: 0, interrupted: false, blocked: false, result: '' };
  const totals = (session.totals ??= { requests: 0, inTokens: 0, outTokens: 0, cachedTokens: 0, retries: 0, fallbacks: 0, turns: 0 });
  const t0 = Date.now();
  // abandonTurn() (a stop that something didn't respond to) moves session.turnGen on: from then on
  // this turn, if it ever wakes up, must leave the conversation alone.
  const gen = (session.turnGen = (session.turnGen ?? 0) + 1);
  const stale = () => session.turnGen !== gen;
  const save = () => { if (stale()) return; try { session.persist?.(); } catch { /* saving must never break a turn */ } };
  const warn = (list) => list.forEach((text) => emit({ type: 'notice', level: 'warn', text }));
  const settings = session.settings ?? {};

  // UserPromptSubmit hooks may block the prompt or add context to it.
  const pre = await hooks(session, 'UserPromptSubmit', { prompt: userText });
  warn(pre.warnings);
  if (pre.blocked) {
    emit({ type: 'notice', level: 'error', text: `Prompt blocked by hook: ${pre.messages.join('; ')}` });
    stats.blocked = true;
    stats.ms = Date.now() - t0;
    return stats;
  }
  let content = pre.context.length ? `${userText}\n\n<hook_context>\n${pre.context.join('\n')}\n</hook_context>` : userText;
  // Tell the model the permission mode when it is new to the conversation or has changed.
  const mode = session.permissions?.mode ?? 'auto';
  if (session.modeAnnounced !== mode) {
    content = `${content}\n\n${modeNote(mode)}`;
    session.modeAnnounced = mode;
  }
  // Things the model should know that happened outside the conversation (e.g. /undo restored files).
  if (session.pendingNotes?.length) {
    content = `${content}\n\n<system-note>\n${session.pendingNotes.join('\n')}\n</system-note>`;
    session.pendingNotes = [];
  }
  const userMessage = { role: 'user', content };
  if (images) userMessage.images = images;
  if (documents) userMessage.documents = documents;
  session.messages.push(userMessage);
  save();

  // Thinking discernment: small, clear edits skip extended thinking; "think hard" asks for more.
  const level = session.isSubagent ? 'normal' : triage(userText).level;
  if (!session.isSubagent && session.autoThinking !== false) {
    if (level === 'simple' && (session.thinking || session.effort !== 'low')) emit({ type: 'notice', level: 'info', text: 'Quick edit: skipping extended thinking' });
    if (level === 'deep') emit({ type: 'notice', level: 'info', text: 'Thinking carefully on this one' });
  }
  if (!session.isSubagent) { beginTurn(session, userText); resetTurnCount(session); }

  const ctx = {
    cwd: session.cwd,
    signal,
    ask: io.ask,
    select: io.select,
    askQuestions: io.askQuestions,
    request: io.request,
    session,
    permissions: session.permissions,
    readRoots: session.readRoots ?? [],
    pauseSpinner: () => io.pause?.(),
    resumeSpinner: (label) => io.resume?.(label),
  };
  const maxSteps = Number(session.maxTurns) > 0 ? Number(session.maxTurns) : DEFAULT_MAX_STEPS;
  const fallback = settingTarget(session, 'fallbackModel', emit);
  let active = null; // the fallback target once the main model has failed this turn
  let compactFailed = false;
  // Images: models that failed a request with images this session get descriptions instead.
  session._noVision ??= new Set();
  const specOf = (t) => `${t.provider?.id}:${t.model}`;
  const visionFor = (t) => supportsVision(t.provider, t.model) && !session._noVision.has(specOf(t));
  const hasImages = () => imagesOf(session.messages).length > 0;
  /** Before a request: shrink the images that go as pictures, or describe them for a model that can't take them. */
  const readyImages = async (t) => {
    if (!hasImages()) return;
    if (visionFor(t)) await prepareImages(session.messages);
    else if (await describeImages(session, visionTarget(session, t), { signal, emit })) save();
  };
  /**
   * A request with images failed: most likely the images (a model that can't read them, or a payload
   * the server won't take). Mark the model text-only for this session, describe the images, and tell
   * the caller to try once more without them. False when the failure isn't about images.
   */
  const imageFallback = async (e, t, step) => {
    if (isAbort(e) || isContextOverflow(e) || (e.partial && e.partial.length)) return false;
    if (!hasImages() || !visionFor(t)) return false;
    const status = Number(e.status) || 0;
    if (!(status >= 400 && status < 600) || [401, 403, 429].includes(status)) return false;
    session._noVision.add(specOf(t));
    emit({ type: 'reply_end' });
    emit({ type: 'notice', level: 'warn', text: `${t.model} failed with the attached image${imagesOf(session.messages).length === 1 ? '' : 's'} (HTTP ${status}). Sending ${imagesOf(session.messages).length === 1 ? 'it' : 'them'} as a text description instead.` });
    await readyImages(t);
    emit({ type: 'request_start', step });
    stats.requests++;
    return true;
  };
  let wroteFiles = false; // since the last verify run
  const sinceVerify = new Set(); // files changed since the last verify run (relative paths)
  const changedFiles = new Set(); // files changed this turn
  let verifyRuns = 0;
  let reviewed = false; // the before-you-finish self-review ran this turn
  const stuck = createStuckDetector(); // notices repeated failures within this turn
  const compact = async (why) => {
    emit({ type: 'notice', level: 'info', text: why });
    try {
      const r = await compactHistory(session, { signal, emit, resume: io.resume, pause: io.pause });
      if (r) {
        emit({ type: 'notice', level: 'info', text: `Conversation compacted: ~${r.before.toLocaleString()} → ~${r.after.toLocaleString()} tokens` });
        session.modeAnnounced = null; // the summary may have dropped the mode note
        save();
        return true;
      }
    } catch (e) {
      if (isAbort(e)) throw e;
      emit({ type: 'notice', level: 'warn', text: `Could not compact the conversation: ${String(e.message).slice(0, 300)}` });
    }
    compactFailed = true;
    return false;
  };

  try {
    for (let step = 0; step < maxSteps; step++) {
      // Anthropic clears old tool results on the server instead (editing the history we send would
      // invalidate the model's thinking blocks), see api-anthropic.js.
      if (session.provider?.type !== 'anthropic' && (await shouldPrune(session))) {
        const freed = pruneToolResults(session.messages);
        if (freed > 0) {
          session.contextTokens = estimateTokens(session.messages);
          emit({ type: 'notice', level: 'info', text: `Cleared old tool output to save context (~${Math.round(freed / 4).toLocaleString()} tokens)` });
          save();
        }
      }
      if (!compactFailed && (await shouldCompact(session))) await compact('Context is nearly full, compacting the conversation…');
      emit({ type: 'request_start', step });
      stats.requests++;
      const tools = enabledToolSchemas(session.permissions).concat(await mcpSchemas(session).catch(() => []));
      let reply;
      // Plan mode may use its own model (planModel); after a failure, the fallback model.
      const planTarget = session.permissions?.mode === 'plan' ? settingTarget(session, 'planModel', emit) : null;
      const target = active ?? planTarget ?? { provider: session.provider, model: session.model, maxTokens: session.maxTokens, spec: session.modelSpec };
      const tune = turnSettings(session, level, step);
      const sendTo = (t) => streamChat({
          provider: t.provider,
          keys: agentKeys({
            provider: t.provider, providers: session.providers, settings, priority: session.rate?.priority ?? 0,
            mainKey: (session.root ?? session).provider?.apiKey ?? null, fallbackKeys: keysFor(t.provider, session.providers, settings),
          }),
          rate: session.rate ?? { priority: 0 },
          model: t.model,
          messages: session.messages,
          tools,
          thinking: tune.thinking,
          effort: tune.effort,
          settings,
          maxTokens: t.maxTokens,
          idleMs: idleMs(session),
          vision: visionFor(t),
          // With a fallback model ready, don't sit through many minutes of "model busy" retries. With
          // pictures in the request, a 503 is more likely the images than a busy model: fail fast so
          // imageFallback can resend them as text.
          busyRetries: hasImages() && visionFor(t) ? 1 : fallback && !active ? 2 : undefined,
          signal,
          on: {
            onRetry: (seconds, reason) => { stats.retries++; totals.retries++; emit({ type: 'retry', seconds, reason }); },
            // Models may still emit some reasoning when thinking is off: hide it then.
            onReasoning: (text) => { if (tune.thinking) emit({ type: 'thinking_delta', text }); },
            onContent: (text) => emit({ type: 'text_delta', text }),
            onToolDelta: (name, args) => emit({ type: 'tool_delta', name, path: /"path"\s*:\s*"([^"]+)"/.exec(args)?.[1], chars: args.length }),
          },
        });
      // Try the main model; if it's busy, down or refuses the key, switch to the fallback model
      // for the rest of this turn (the next turn starts on the main model again).
      const request = async () => {
        try {
          await readyImages(target);
          try {
            return await sendTo(target);
          } catch (e) {
            if (!(await imageFallback(e, target, step))) throw e;
            return await sendTo(target);
          }
        } catch (e) {
          if (isAbort(e) || active || !fallback || !fallbackWorthy(e) || (e.partial && e.partial.length)) throw e;
          active = fallback;
          stats.fallback = fallback.spec;
          totals.fallbacks++;
          emit({ type: 'reply_end' });
          emit({ type: 'notice', level: 'warn', text: `${target.spec ?? session.modelSpec} failed (${String(e.message).slice(0, 160)}). Using the fallback model ${stats.fallback} for the rest of this turn.` });
          emit({ type: 'request_start', step });
          stats.requests++;
          await readyImages(active);
          return await sendTo(active);
        }
      };
      // What this request's history was estimated at, to learn how far off the estimate is.
      let sentEstimate = estimateTokens(session.messages);
      try {
        try {
          reply = await request();
        } catch (e) {
          // The provider refused the request because the history is too long: compact and try once more.
          if (isAbort(e) || !isContextOverflow(e)) throw e;
          // Errors such as NIM's "prompt (length N) is longer than the maximum model length of M" give
          // the true sizes: keep them, so later checks stop trusting the estimate that overflowed.
          learnFromOverflow(session, e, sentEstimate);
          if (compactFailed) throw e;
          emit({ type: 'reply_end' });
          if (!(await compact('The conversation no longer fits the model\'s context, compacting…'))) throw e;
          emit({ type: 'request_start', step });
          stats.requests++;
          sentEstimate = estimateTokens(session.messages);
          reply = await request();
        }
      } catch (e) {
        emit({ type: 'reply_end' });
        if (isAbort(e) && e.partial && !stale()) session.messages.push({ role: 'assistant', content: e.partial + '\n[interrupted by user]' });
        throw e;
      }
      emit({ type: 'reply_end' });
      if (stale()) throw Object.assign(new Error('aborted'), { name: 'AbortError' });

      // stats.requests counts every attempt (above); addUsage counts replies, so keep requests aside.
      const req = stats.requests;
      addUsage(stats, reply);
      stats.requests = req;
      addUsage(totals, reply);
      if (reply.textToolCalls) emit({ type: 'notice', level: 'info', text: '(the model wrote its tool call as text; it was run as a normal tool call)' });
      if (reply.usage) {
        // Size of the conversation as of this reply = how full the context window is.
        session.contextTokens = (reply.usage.prompt_tokens ?? 0) + (reply.usage.completion_tokens ?? 0);
        calibrate(session, sentEstimate, reply.usage.prompt_tokens);
      }

      const assistant = { role: 'assistant', content: reply.content || '' };
      if (reply.toolCalls.length) assistant.tool_calls = reply.toolCalls;
      // Thinking models that need their reasoning back during a tool loop (see api.js) get it stored.
      if (reply.reasoning && reply.keepReasoning) assistant.reasoning_content = reply.reasoning;
      // Anthropic: the reply's own content blocks (thinking with signatures) go back unchanged.
      if (reply.anthropicContent) assistant.anthropic_content = reply.anthropicContent;
      if (reply.refusal) emit({ type: 'notice', level: 'warn', text: 'The model declined this request (safety refusal).' });
      session.messages.push(assistant);
      if (reply.content) stats.result = reply.content;
      emit({ type: 'assistant', content: assistant.content, tool_calls: assistant.tool_calls, usage: reply.usage, finishReason: reply.finishReason,
        timing: reply.timing, cachedTokens: reply.cachedTokens, model: (active ?? target).spec ?? session.modelSpec });

      if (reply.finishReason === 'length' && !reply.toolCalls.length) {
        emit({ type: 'notice', level: 'info', text: '(reply cut off at the max token limit)' });
      }
      if (!reply.toolCalls.length) {
        // The model thinks it's done. If it changed files, run the project's check, then (for
        // turns that aren't quick edits) one short self-review against the request.
        if (wroteFiles && (await verify())) continue;
        if (selfReview()) continue;
        break;
      }

      const stop = await runToolCalls(reply);
      save();
      if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (stop) break;
      if (step === maxSteps - 1) emit({ type: 'notice', level: 'info', text: `stopped after ${maxSteps} steps (--max-turns); say "continue" to keep going` });
    }
  } catch (e) {
    if (isAbort(e)) {
      stats.interrupted = true;
      // Ensure every tool call in the last assistant message has a result.
      if (!stale()) fixDanglingToolCalls(session.messages);
    } else {
      throw e;
    }
  } finally {
    stats.ms = Date.now() - t0;
    if (!session.isSubagent && !stale()) { totals.turns++; endTurn(session); }
    save();
  }
  if (stale()) return stats;

  const stopHook = await hooks(session, 'Stop', { stats: { ...stats, result: undefined } });
  warn(stopHook.warnings);
  return stats;

  // ── Helpers (closures over this turn's state) ──────────────────────────────

  /**
   * Run a reply's tool calls. Every call gets a tool message back, in order. A leading run of
   * read-only calls is started all at once; results are still shown and recorded in order.
   * Returns true when the turn should stop (the user denied something).
   */
  async function runToolCalls(reply) {
    const parsed = reply.toolCalls.map((call) => {
      const name = call.function.name;
      try { return { call, name, args: JSON.parse(call.function.arguments || '{}') }; } catch (e) { return { call, name, error: e }; }
    });
    const mode = session.permissions?.mode;
    const canParallel = mode !== 'manual' && !session.permissions?.canUseTool;
    const started = new Map();
    if (canParallel) {
      const lead = [];
      for (const p of parsed) {
        if (p.error || !PARALLEL_TOOLS.has(p.name)) break;
        lead.push(p);
      }
      // Only worth it for two or more; a single call just runs in the loop below.
      if (lead.length >= 2) for (const p of lead) started.set(p, execute(p.name, p.args, p.call.id));
    }

    let stop = false;
    const renders = []; // screenshots from render_page, shown to the model after this reply's results
    // Screenshots go to a model that reads images, or to one a vision model can describe them for.
    const vision = () => { const t = active ?? { provider: session.provider, model: session.model }; return visionFor(t) || !!visionTarget(session, t); };
    for (const p of parsed) {
      if (stale()) return true;
      const { call, name } = p;
      if (stop || signal.aborted) {
        session.messages.push({ role: 'tool', tool_call_id: call.id, content: 'Skipped: the turn was stopped.' });
        continue;
      }
      if (p.error) {
        // Usually the reply hit the output token limit partway through the arguments.
        // (api.js replaces these broken arguments with {} before the next request.)
        const cutOff = reply.finishReason === 'length';
        emit({ type: 'tool_use', id: call.id, name, input: { path: /"path"\s*:\s*"([^"]+)"/.exec(call.function.arguments)?.[1] }, malformed: true });
        const content = cutOff
          ? `Error: your reply was cut off at the output token limit while writing the arguments for ${name}, so nothing was done. ` +
            'Split large content into parts: call write_file with the first part (about 200 lines), then append_file for each further part, one call per reply.'
          : `Error: arguments were not valid JSON (${p.error.message}). Send the call again with valid JSON.`;
        emit({
          type: 'tool_result', id: call.id, name, isError: true, content,
          summary: cutOff ? `Reply hit the ${session.maxTokens.toLocaleString()}-token output limit mid-call; asking the model to split it up.`
            : 'The model sent malformed arguments; asking it to retry.',
        });
        session.messages.push({ role: 'tool', tool_call_id: call.id, content });
        continue;
      }

      emit({ type: 'tool_use', id: call.id, name, input: p.args });
      let res = await (started.get(p) ?? execute(name, p.args, call.id));
      if (stale()) return true;
      if (res.switchMode) {
        if (session.setMode) session.setMode(res.switchMode);
        else session.permissions.mode = res.switchMode;
        session.modeAnnounced = res.switchMode;
        res = { ...res, result: `${res.result}\n\n${modeNote(res.switchMode)}` };
        emit({ type: 'mode', mode: res.switchMode });
      }
      // Going round in circles (the same failing call again, edit/re-read loops): say so.
      const stuckNote = res.denied ? null : stuck.record(name, p.args, !!res.isError);
      if (stuckNote) {
        res = { ...res, result: `${res.result}\n\n${stuckNote}` };
        emit({ type: 'notice', level: 'info', text: 'Repeating itself: asked the model to step back and try a different approach' });
      }
      // Tool results are text: screenshots reach the model as a user message after this reply's results.
      if (res.images?.length) {
        if (vision()) { renders.push({ target: String(p.args.target ?? ''), images: res.images }); res = { ...res, result: `${res.result}\nThe screenshots follow in the next message.` }; }
        else res = { ...res, result: `${res.result}\n(This model can't read images, so the screenshots were not sent: rely on the findings above.)` };
      }
      emit({ type: 'tool_result', id: call.id, name, summary: res.summary, isError: !!res.isError, content: String(res.result), ...(res.display ? { display: res.display } : {}) });
      session.messages.push({ role: 'tool', tool_call_id: call.id, content: String(res.result) });
      if (!res.isError && WRITE_TOOLS.has(name)) {
        wroteFiles = true;
        const target = name === 'move_file' ? p.args.to : p.args.path;
        if (typeof target === 'string') {
          const relPath = path.relative(session.cwd, path.resolve(session.cwd, target)).replace(/\\/g, '/');
          sinceVerify.add(relPath);
          changedFiles.add(relPath);
        }
        session.onWrite?.(target);
      }
      if (res.finalText) stats.result = res.finalText;
      if (res.stopTurn) stop = true;
    }
    if (renders.length && !stop && !stale()) {
      const what = renders.map((r) => `${r.target} (${r.images.length} screenshot${r.images.length === 1 ? '' : 's'}, narrowest width first)`).join('; ');
      session.messages.push({
        role: 'user',
        content: `<render>\nScreenshots from render_page: ${what}. Look for layout, spacing, alignment, wrapping, overflow and contrast problems; fix what you find and render again (at most 3 rounds).\n</render>`,
        images: renders.flatMap((r) => r.images),
      });
    }
    return stop;
  }

  /** One tool call with its hooks. Never throws. */
  async function execute(name, args, callId) {
    const names = [name, LABELS[name]];
    const preHook = await hooks(session, 'PreToolUse', { tool_name: name, tool_input: args }, names);
    warn(preHook.warnings);
    if (preHook.blocked) {
      const why = preHook.messages.join('; ');
      return { summary: `Blocked by hook: ${why}`, result: `This tool call was blocked by a PreToolUse hook: ${why}`, isError: true };
    }
    if (name === 'task' && (session.permissions?.deny?.has('task') || session.permissions?.deny?.has('Task'))) {
      return { summary: 'Disabled by settings', result: 'The task tool is disabled by the user\'s settings. Do not use it.', isError: true };
    }
    let res;
    try {
      const forcesIo = { emit, request: io.request, ask: io.ask, select: io.select, askQuestions: io.askQuestions, stats, signal, callId };
      if (name === 'task') res = await deploy(session, 'infantry', { ...args, access: 'read' }, forcesIo);
      else if (name === 'send_cavalry') res = await deploy(session, 'cavalry', args, forcesIo);
      else if (name === 'send_infantry') res = await deploy(session, 'infantry', args, forcesIo);
      else if (name.startsWith('mcp__')) {
        // MCP tools follow the same deny list as built-ins.
        if (session.permissions?.deny?.has(name)) {
          res = { summary: 'Disabled by settings', result: `The tool ${name} is disabled by the user's settings. Do not use it.`, isError: true };
        } else {
          const out = await mcpCall(session, name, args);
          res = { summary: `MCP ${name.split('__')[1] ?? ''}`, result: out, isError: out.startsWith('Error:') };
        }
      }
      else res = await runTool(name, args, ctx);
    } catch (e) {
      if (isAbort(e)) return { summary: 'Interrupted', result: 'Interrupted by user.', isError: true };
      res = { summary: `Error: ${String(e.message).slice(0, 120)}`, result: `Error: ${e.message}`, isError: true };
    }
    const postHook = await hooks(session, 'PostToolUse', { tool_name: name, tool_input: args, tool_response: String(res.result).slice(0, 20_000) }, names);
    warn(postHook.warnings);
    if (postHook.blocked) res = { ...res, result: `${res.result}\n\nFeedback from a PostToolUse hook: ${postHook.messages.join('; ')}` };
    return res;
  }

  /**
   * After the model changed files and says it is done, run the project's check: settings.verifyCommand,
   * or when that is unset, one derived from the project for the files changed (snapshot.js
   * deriveVerifyCommand; only when the permission mode would run it without asking).
   * verifyCommand: false turns this off. On failure the output goes back to the model to fix (at
   * most verifyMaxAttempts times: default 2, or 1 for a derived check, which may have been failing
   * before the change). Returns true to continue.
   */
  async function verify() {
    if (session.isSubagent || session.permissions?.mode === 'plan') return false;
    let cmd = settings.verifyCommand;
    const files = [...sinceVerify];
    wroteFiles = false;
    sinceVerify.clear();
    if (cmd === false || cmd === '') return false;
    const auto = !cmd;
    if (auto) {
      cmd = deriveVerifyCommand(session.cwd, files);
      if (!cmd || decide(session.permissions?.mode ?? 'auto', 'run_command', { command: cmd }, session.cwd) !== 'allow') return false;
    }
    const max = Number(settings.verifyMaxAttempts) >= 0 ? Number(settings.verifyMaxAttempts) : auto ? 1 : 2;
    const label = auto ? 'Check' : 'verifyCommand';
    emit({ type: 'tool_use', id: `verify_${verifyRuns}`, name: 'run_command', input: { command: cmd } });
    io.resume?.('Checking');
    const r = await runCheckCommand(cmd, session.cwd, signal);
    io.pause?.();
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const ok = r.code === 0;
    emit({ type: 'tool_result', id: `verify_${verifyRuns}`, name: 'run_command', isError: !ok, content: r.output, summary: ok ? `${label} passed` : `${label} failed (exit code ${r.code})`,
      display: { kind: 'check', command: cmd, exitCode: r.code, attempt: verifyRuns + 1, maxAttempts: max, auto } });
    if (ok) { stuck.reset(); return false; }
    if (verifyRuns >= max) {
      emit({ type: 'notice', level: 'warn', text: `${auto ? `The check (${cmd})` : 'verifyCommand'} still fails after ${max} fix attempt${max === 1 ? '' : 's'}; stopping here.` });
      return false;
    }
    verifyRuns++;
    session.messages.push({
      role: 'user',
      content: `<verify>\nThe project's check \`${cmd}\`${auto ? ' (run automatically because you changed code)' : ''} failed after your changes (exit code ${r.code}). Output:\n${r.output.slice(-8000)}\n</verify>\n` +
        'Fix the cause of these failures, then finish. If a failure is unrelated to your change (it was already failing), say so instead of changing unrelated code.',
    });
    save();
    return true;
  }

  /**
   * Once per turn, for turns that changed files and weren't a quick edit: ask the model to check
   * its diff against the request before it finishes (settings.selfReview: false turns it off).
   * Returns true to continue.
   */
  function selfReview() {
    if (reviewed || !changedFiles.size || level === 'simple' || session.isSubagent || settings.selfReview === false) return false;
    if (session.permissions?.mode === 'plan') return false;
    reviewed = true;
    const list = [...changedFiles].slice(0, 20).join(', ') + (changedFiles.size > 20 ? `, and ${changedFiles.size - 20} more` : '');
    session.messages.push({
      role: 'user',
      content: `<self-review>\nBefore you finish, check your work against the request. Files changed this turn: ${list}.\n` +
        '- Is everything that was asked done, and nothing that wasn\'t (no unrequested refactors or reformatting)?\n' +
        '- Any debug logging, temporary files or commented-out code left behind?\n' +
        '- Does your summary match what you changed, and say what you verified and what you didn\'t?\n' +
        'Fix anything that is off. Then give your final summary, short, without repeating this checklist.\n</self-review>',
    });
    save();
    return true;
  }
}

// ── Sub-agents ──────────────────────────────────────────────────────────────
// Cavalry and Infantry live in forces.js. The old `task` tool (and runSubagent, for the SDK) sends a
// read-only Infantry scout.
export const DEFAULT_SUBAGENT_STEPS = 30;

/** Run a read-only Infantry scout and return its report as a tool result. */
export async function runSubagent(session, args, { signal, emit = () => {}, stats } = {}) {
  return deploy(session, 'infantry', { ...args, access: 'read' }, { signal, emit, stats });
}

const idleMs = (session) => {
  const s = Number(session.settings?.streamIdleTimeout);
  return s > 0 ? s * 1000 : DEFAULT_IDLE_MS;
};

/**
 * A model from settings (fallbackModel, auxModel, planModel) as { provider, model, maxTokens, spec },
 * or null when it isn't set, can't be used (warned about once) or is the main model already.
 */
export function settingTarget(session, key, emit = () => {}) {
  const t = resolveTarget(session.settings?.[key], session.providers, session.settings);
  if (!t) return null;
  if (t.error) {
    session._warned ??= new Set();
    if (!session._warned.has(key)) { session._warned.add(key); emit({ type: 'notice', level: 'warn', text: `${key} ${t.error}` }); }
    return null;
  }
  if (t.provider.id === session.provider?.id && t.model === session.model) return null;
  return t;
}

/** The fallback model from settings.fallbackModel, or null. */
export const fallbackTarget = (session, emit) => settingTarget(session, 'fallbackModel', emit);

/**
 * Give up on a turn that was stopped but hasn't ended (something ignored the stop). The conversation
 * is closed off as if it had stopped normally, and the turn leaves it alone if it ever finishes.
 */
export function abandonTurn(session) {
  session.turnGen = (session.turnGen ?? 0) + 1;
  fixDanglingToolCalls(session.messages);
  if (!session.isSubagent) {
    endTurn(session);
    if (session.totals) session.totals.turns++;
  }
  try { session.persist?.(); } catch { /* ignore */ }
}

export function fixDanglingToolCalls(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.tool_calls) {
      const answered = new Set(messages.slice(i + 1).filter((x) => x.role === 'tool').map((x) => x.tool_call_id));
      for (const tc of m.tool_calls) {
        if (!answered.has(tc.id)) messages.push({ role: 'tool', tool_call_id: tc.id, content: 'Interrupted by user.' });
      }
      return;
    }
    if (m.role === 'user') return;
  }
}

// Re-exported for the renderer.
export { describeCall };
