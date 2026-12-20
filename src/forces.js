// Cavalry and Infantry: the agents the model sends out with send_cavalry and send_infantry.
//
// Chain of command: the main session can send Cavalry and Infantry, Cavalry only Infantry, and
// Infantry no one. Each agent runs the normal agent loop (runTurn) in its own context and returns
// only a report. Everything they do is reported to the front end as events tagged with
// `agent: { id, rank, parentId }`, plus agent_start / agent_status / agent_end.
//
// Limits (settings, per user conversation): maxCavalry (2) and maxInfantry (3) running at once,
// the rest wait as "queued"; maxAgentsPerTurn (12) agents in one user turn. Every model request goes
// through the shared rate queue (ratelimit.js) at priority Cavalry 1 / Infantry 2, so the main
// session always gets its turn and the provider's per-minute limit holds.
import path from 'node:path';
import { runTurn, settingTarget } from './agent.js';
import { resolveTarget } from './providers.js';
import { planModeBlock } from './permissions.js';
import { checkpoints } from './checkpoint.js';
import { claim, release } from './claims.js';
import { loadAgentTypes, resolveType, typePrompt, deniedTools, typeLines, RANK_NAME } from './agents.js';
import { toolSchemas } from './tools.js';
import { PRIORITY } from './ratelimit.js';

export const DEFAULTS = { maxCavalry: 2, maxInfantry: 3, maxAgentsPerTurn: 12, cavalryMaxSteps: 60, infantryMaxSteps: 30 };

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const num = (v, d) => (Number(v) > 0 ? Number(v) : d);

/** The forces state of the user's conversation (shared by every agent under it). */
export function forcesOf(session) {
  const root = session.root ?? session;
  return (root.forces ??= { agents: new Map(), seq: 0, turnCount: 0, slots: { cavalry: { running: 0, waiters: [] }, infantry: { running: 0, waiters: [] } } });
}

/** Start of a user turn: the per-turn count starts again. */
export function resetTurnCount(session) { forcesOf(session).turnCount = 0; }

/** Wait for a running slot of this rank. Resolves to a release function. */
function takeSlot(session, rank, max, signal) {
  const slot = forcesOf(session).slots[rank];
  const release = () => {
    slot.running--;
    const next = slot.waiters.shift();
    if (next) { slot.running++; next.resolve(release); }
  };
  if (slot.running < max) { slot.running++; return Promise.resolve(release); }
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const w = { resolve: (r) => { signal?.removeEventListener('abort', onAbort); resolve(r); } };
    const onAbort = () => { const i = slot.waiters.indexOf(w); if (i >= 0) slot.waiters.splice(i, 1); reject(abortError()); };
    signal?.addEventListener('abort', onAbort, { once: true });
    slot.waiters.push(w);
  });
}

/** One prompt or menu at a time in the terminal, when several soldiers need an answer at once. */
function serialized(fn, root) {
  if (!fn) return undefined;
  return (...a) => {
    const run = (root._askChain ?? Promise.resolve()).then(() => fn(...a));
    root._askChain = run.catch(() => {});
    return run;
  };
}

/** The "Your forces" part of a system prompt: which types this session may send. */
export function forcesPrompt(types, rank = 'main') {
  if (rank === 'infantry' || !types?.size) return '';
  const cav = rank === 'main' ? typeLines(types, 'cavalry') : [];
  const inf = typeLines(types, 'infantry');
  return `\n\n# Your forces
You can delegate. ${rank === 'main' ? 'send_cavalry sends a Cavalry general to lead a large multi-part objective; ' : ''}send_infantry sends an Infantry soldier to do one concrete task (access "read" to explore and report, "write" to change the files you give it).
Delegate when work splits into independent parts or would fill your context; do small, tightly connected changes yourself. Agents that don't depend on each other go in the same reply: they work at the same time.
${cav.length ? `Cavalry types:\n${cav.map((l) => `- ${l}`).join('\n')}\n` : ''}Infantry types:
${inf.map((l) => `- ${l}`).join('\n')}`;
}

/** Stop one running agent (and everything it sent). Returns true if it was running. */
export function stopAgent(session, id) {
  const rec = forcesOf(session).agents.get(id);
  if (!rec || !rec.controller || rec.state === 'done' || rec.state === 'failed' || rec.state === 'stopped') return false;
  rec.stoppedByUser = true;
  rec.controller.abort();
  return true;
}

/** A plain copy of an agent's record for the front end (withMessages: and the saved session). */
export function agentSummary(rec, { withMessages = false } = {}) {
  const { controller, session: _s, stoppedByUser, messages, ...rest } = rec;
  return { ...rest, changedFiles: [...(rec.changedFiles ?? [])], ...(withMessages ? { messages: messages ?? null } : {}) };
}

/** Every agent of the conversation, oldest first. */
export const listAgents = (session, opts) => [...forcesOf(session).agents.values()].map((r) => agentSummary(r, opts));

/** Put saved agents back (on resume). None of them is running any more. */
export function restoreAgents(session, saved = []) {
  const forces = forcesOf(session);
  for (const a of saved) {
    if (!a?.id) continue;
    const state = ['done', 'failed', 'stopped'].includes(a.state) ? a.state : 'stopped';
    forces.agents.set(a.id, { ...a, state, changedFiles: new Set(a.changedFiles ?? []), controller: null });
    const n = Number(/-(\d+)$/.exec(a.id)?.[1]);
    if (n > forces.seq) forces.seq = n;
  }
}

const fail = (summary, result) => ({ summary, result, isError: true });

/**
 * Send an agent. parent: the session sending it; rank: 'cavalry' | 'infantry';
 * args: { description, objective | prompt, type, access, files }; io: the parent turn's
 * { emit, request, ask, select, stats, signal }. Never throws except AbortError when the parent
 * turn is stopped. Returns a tool result.
 */
export async function deploy(parent, rank, args = {}, io = {}) {
  const root = parent.root ?? parent;
  const settings = root.settings ?? {};
  const emit = io.emit ?? (() => {});
  const forces = forcesOf(root);
  const tool = rank === 'cavalry' ? 'send_cavalry' : 'send_infantry';
  const from = parent.rank ?? 'main';

  // Chain of command.
  if (from === 'infantry') return fail('Infantry cannot send agents', 'Error: Infantry soldiers cannot send other agents. Do the task yourself and report back.');
  if (from === 'cavalry' && rank === 'cavalry') return fail('Cavalry cannot send Cavalry', 'Error: a Cavalry general can send only Infantry (send_infantry), not other Cavalry.');
  const deny = parent.permissions?.deny;
  if (deny?.has(tool) || deny?.has(rank === 'cavalry' ? 'Cavalry' : 'Infantry')) return fail('Disabled by settings', `The ${tool} tool is disabled by the user's settings. Do not use it.`);

  const description = String(args.description ?? '').trim().slice(0, 80) || (rank === 'cavalry' ? 'objective' : 'task');
  const prompt = String(args.objective ?? args.prompt ?? '').trim();
  if (!prompt) return fail('No task given', `Error: ${tool} needs ${rank === 'cavalry' ? 'an objective' : 'a prompt'}.`);

  const types = root.agentTypes ?? (root.agentTypes = loadAgentTypes(root.cwd, settings));
  const wanted = String(args.access ?? '').toLowerCase();
  // Infantry: the access asked for, else the named type's, else read-only. A read-only type stays read-only.
  const named = args.type ? resolveType(types, rank, args.type, undefined) : null;
  const namedFits = named && named.name === String(args.type).toLowerCase().trim();
  let access = rank === 'cavalry' ? 'write' : wanted === 'write' || wanted === 'read' ? wanted : namedFits && named.access ? named.access : 'read';
  if (rank === 'infantry' && namedFits && named.access === 'read') access = 'read';
  const type = namedFits ? named : resolveType(types, rank, null, access);

  const mode = root.permissions?.mode ?? 'auto';
  if (mode === 'plan') {
    const why = planModeBlock(tool, { access });
    if (why) return fail('Blocked: plan mode is read-only', why);
  }
  if (forces.turnCount >= num(settings.maxAgentsPerTurn, DEFAULTS.maxAgentsPerTurn)) {
    return fail('Too many agents this turn', `Error: ${forces.turnCount} agents were already sent this turn (the limit is ${num(settings.maxAgentsPerTurn, DEFAULTS.maxAgentsPerTurn)}). Finish the work yourself or wait for the next message.`);
  }
  const files = Array.isArray(args.files) ? args.files.map(String).filter(Boolean) : args.files ? [String(args.files)] : [];
  if (rank === 'infantry' && access === 'write' && !files.length) {
    return fail('No files assigned', 'Error: a soldier with access "write" must be given the files (or folders) it owns in files. Send it again with files, or use access "read".');
  }

  const id = `${rank}-${++forces.seq}`;
  let claimed = [];
  if (rank === 'infantry' && access === 'write') {
    const c = claim(root, root.cwd, id, description, files);
    if (!c.ok) {
      return fail(`${c.conflict.path} is already assigned`, `Error: ${c.conflict.path} already belongs to Infantry "${c.conflict.owner.label}", which is still working. ` +
        'Give this soldier other files, or send it after that one reports back.');
    }
    claimed = c.paths;
  }
  forces.turnCount++;

  // Which model: the type's own, then cavalryModel / infantryModel, then auxModel, then the main model.
  const warnEmit = (e) => emit({ ...e, agent: { id, rank, parentId: parent.agentId ?? null } });
  let target = null;
  if (type.model) {
    const t = resolveTarget(type.model, root.providers, settings);
    if (t && !t.error) target = t;
    else if (t?.error) warnEmit({ type: 'notice', level: 'warn', text: `Agent type ${type.name}: ${t.error} Using the default model.` });
  }
  target ??= settingTarget(root, `${rank}Model`, warnEmit) ?? settingTarget(root, 'auxModel', warnEmit)
    ?? { provider: root.provider, model: root.model, maxTokens: root.maxTokens, spec: root.modelSpec };

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (io.signal?.aborted) controller.abort();
  else io.signal?.addEventListener('abort', onParentAbort, { once: true });

  const rec = {
    id, rank, type: type.name, description, parentId: parent.agentId ?? null, callId: io.callId ?? null, access, files: claimed.map((p) => path.relative(root.cwd, p) || '.'),
    model: target.spec ?? root.modelSpec, state: 'queued', step: 0, requests: 0, startedAt: Date.now(), endedAt: null,
    report: null, changedFiles: new Set(), stats: null, controller, messages: null,
  };
  forces.agents.set(id, rec);
  const tag = { id, rank, parentId: rec.parentId };
  const status = (state) => {
    if (rec.state === state && state !== 'working') return;
    rec.state = state;
    emit({ type: 'agent_status', agent: tag, id, state, step: rec.step, requests: rec.requests });
  };
  emit({ type: 'agent_start', agent: tag, id, rank, agentType: type.name, description, parentId: rec.parentId, callId: rec.callId, files: rec.files, access, model: rec.model, prompt: prompt.slice(0, 4000) });

  let releaseSlot = null;
  let result;
  try {
    const max = rank === 'cavalry' ? num(settings.maxCavalry, DEFAULTS.maxCavalry) : num(settings.maxInfantry, DEFAULTS.maxInfantry);
    releaseSlot = await takeSlot(root, rank, max, controller.signal);
    status('working');

    const denied = new Set([...deniedTools(rank, access), ...(root.permissions?.deny ?? [])]);
    if (type.tools) for (const t of toolSchemas) if (!type.tools.includes(t.function.name)) denied.add(t.function.name);
    const scout = rank === 'infantry' && access === 'read';
    const childMode = scout ? 'plan' : mode;
    const child = {
      isSubagent: true, rank, access, agentId: id, parentId: rec.parentId, root, claimed, description,
      cwd: root.cwd, settings: { ...settings, verifyCommand: undefined },
      providers: root.providers, provider: target.provider, model: target.model, modelSpec: target.spec ?? root.modelSpec,
      maxTokens: scout ? Math.min(target.maxTokens, 16_384) : target.maxTokens,
      thinking: rank === 'cavalry' ? !!root.thinking : false, effort: root.effort, autoThinking: false,
      maxTurns: rank === 'cavalry' ? num(settings.cavalryMaxSteps, DEFAULTS.cavalryMaxSteps) : num(settings.subagentMaxSteps ?? settings.infantryMaxSteps, DEFAULTS.infantryMaxSteps),
      messages: [{ role: 'system', content: typePrompt(type, root.cwd) + (rank === 'cavalry' ? forcesPrompt(types, 'cavalry') : '') }],
      modeAnnounced: childMode,
      permissions: { mode: childMode, allow: root.permissions?.allow ?? new Set(), always: root.permissions?.always ?? new Set(), deny: denied, canUseTool: root.permissions?.canUseTool },
      readRoots: root.readRoots ?? [], skills: root.skills ?? new Map(), agentTypes: types,
      totals: root.totals, contextWindow: target.provider === root.provider && target.model === root.model ? root.contextWindow : null,
      checkpoints: checkpoints(root),
      rate: { priority: PRIORITY[rank], agentId: id },
      onWrite: (p) => { if (p) rec.changedFiles.add(String(p)); },
      todos: [],
    };
    rec.session = child;

    const childIo = {
      emit: (e) => {
        if (e.agent) { emit(e); return; } // from an agent this one sent: already tagged
        if (e.type === 'request_start') { rec.step++; rec.requests++; status('working'); }
        else if (e.type === 'retry' && /rate limit \(/.test(String(e.reason))) status('waiting_for_rate');
        else if (e.type === 'reply_end' && rec.state === 'waiting_for_rate') status('working');
        emit({ ...e, agent: tag });
      },
      request: io.request ? async (req) => {
        status('waiting_for_approval');
        try { return await io.request({ ...req, agent: { id, rank, description } }); } finally { status('working'); }
      } : undefined,
      ask: serialized(io.ask, root),
      select: serialized(io.select, root),
      askQuestions: serialized(io.askQuestions, root),
    };

    const task = rank === 'infantry' && access === 'write'
      ? `${prompt}\n\nYour files (only these may be changed): ${rec.files.join(', ')}`
      : prompt;
    const r = await runTurn(child, task, childIo, controller.signal);
    rec.messages = child.messages.slice(1);
    rec.stats = { requests: r.requests, inTokens: r.inTokens, outTokens: r.outTokens, cachedTokens: r.cachedTokens, ms: r.ms };
    if (io.stats) {
      io.stats.requests += r.requests;
      io.stats.inTokens += r.inTokens;
      io.stats.outTokens += r.outTokens;
      io.stats.cachedTokens += r.cachedTokens;
    }
    const changed = [...rec.changedFiles];
    const filesNote = changed.length ? `\n\nFiles changed: ${changed.join(', ')}` : '';
    const label = `${RANK_NAME[rank]} "${description}"`;
    if (r.interrupted) {
      if (io.signal?.aborted) throw abortError();
      rec.report = String(r.result ?? '').trim() || null;
      result = fail(`${label} was stopped`, `The user stopped this ${rank === 'cavalry' ? 'general' : 'soldier'} before it finished.${rec.report ? ` Its last words: ${rec.report}` : ''}${filesNote}`);
      status('stopped');
    } else {
      const report = String(r.result ?? '').trim() || `The ${rank === 'cavalry' ? 'general' : 'soldier'} finished without writing a report.`;
      rec.report = report;
      result = {
        summary: `${label}: ${r.requests} request${r.requests === 1 ? '' : 's'}, ${Math.round((r.inTokens + r.outTokens) / 1000)}k tokens${changed.length ? `, ${changed.length} file${changed.length === 1 ? '' : 's'} changed` : ''}`,
        result: report + filesNote,
      };
      status('done');
    }
  } catch (e) {
    if (e?.name === 'AbortError' || io.signal?.aborted) {
      if (io.signal?.aborted) { rec.state = 'stopped'; finish(); throw abortError(); }
      result = fail(`${RANK_NAME[rank]} "${description}" was stopped`, 'The user stopped this agent before it started.');
      status('stopped');
    } else {
      rec.report = null;
      result = fail(`${RANK_NAME[rank]} "${description}" failed`, `Error: the ${rank === 'cavalry' ? 'general' : 'soldier'} failed: ${String(e?.message ?? e).slice(0, 500)}`);
      status('failed');
    }
  }
  finish();
  return result;

  function finish() {
    if (rec.endedAt) return;
    rec.endedAt = Date.now();
    releaseSlot?.();
    release(root, id);
    io.signal?.removeEventListener('abort', onParentAbort);
    rec.controller = null;
    rec.session = null;
    emit({ type: 'agent_end', agent: tag, id, state: rec.state, report: rec.report, changedFiles: [...rec.changedFiles], stats: rec.stats });
  }
}
