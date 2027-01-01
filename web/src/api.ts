// The one module that talks to the server. Components never call fetch themselves: the desktop
// shell will swap this module's transport out later, so everything the app needs from the engine
// goes through here.
//
// The token arrives once, in the URL fragment that `h-chat web` opens (#token=…). It is read at
// start-up, removed from the address bar, kept in memory only and sent as a header.

import { desktop } from './platform';

export const TOKEN_HEADER = 'x-hieries-token';

// ── Types (mirror src/server.js and the event list at the top of src/agent.js) ──
export type Mode = 'auto' | 'manual' | 'plan' | 'ultracode';

export interface SessionInfo {
  id: string;
  cwd: string;
  cwdShort: string;
  folder: string;
  branch: string | null;
  title: string | null;
  model: string;
  mode: Mode;
  running: boolean;
  provider: { id: string; name: string; available: boolean } | null;
  /** Desktop: the user hasn't agreed yet to send messages to this online provider. */
  needsConsent?: boolean;
  pending: ApprovalRequest[];
  todos: Todo[];
  empty: boolean;
  busy: string | null;
  usage: Usage;
  effort: string | null;
  effortLevels: string[];
  thinking: boolean;
  autoThinking: boolean;
  /** Cavalry and Infantry sent in this conversation (without their messages). */
  agents?: AgentInfo[];
}

// ── Cavalry (agents) and Infantry (sub-agents) ──────────────────────────────
export type AgentRank = 'cavalry' | 'infantry';
export type AgentState = 'queued' | 'working' | 'waiting_for_rate' | 'waiting_for_approval' | 'done' | 'failed' | 'stopped';
/** On every event that happened inside an agent. */
export interface AgentTag { id: string; rank: AgentRank; parentId: string | null }
export interface AgentStats { requests: number; inTokens: number; outTokens: number; cachedTokens?: number; ms?: number }
export interface AgentInfo {
  id: string; rank: AgentRank; type: string; description: string; parentId: string | null; callId: string | null;
  access: 'read' | 'write'; files: string[]; model: string; state: AgentState; step: number; requests: number;
  startedAt: number; endedAt: number | null; report: string | null; changedFiles: string[]; stats: AgentStats | null;
}
export interface AgentTypeInfo { name: string; rank: AgentRank; access: 'read' | 'write' | null; description: string; scope: string; model: string | null; tools: string[] | null; file: string | null }
export interface RateState { used: number; rpm: number | null; waiting: number; byWho: { main: number; cavalry: number; infantry: number } | null }

export interface Usage {
  contextTokens: number; contextWindow: number; contextWindowKnown: boolean; compactAt: number; autoCompact: boolean;
  requests: number; inTokens: number; outTokens: number; cachedTokens: number; retries: number; fallbacks: number; turns: number;
  ttftMs: number | null; tokensPerSec: number | null; requestsLastMinute: number; rpm: number | null;
  /** Requests waiting in the shared queue, and this minute's requests split by who made them. */
  rateWaiting?: number; rateByWho?: { main: number; cavalry: number; infantry: number } | null;
}
export interface RewindTurn { id: number; label: string; at: number; files: string[]; moves: string[]; added: number; removed: number; conflicts: string[] }
export interface UserSettings { model: string | null; fallbackModel: string | null; mode: Mode; autoThinking: boolean; thinking: boolean; autoCompact: boolean; file: string }
/** Commands, MCP servers and hooks managed in Settings. Only "user" and "project" ones can be changed. */
export interface CommandRow { name: string; description: string; scope: string; editable: boolean; file: string }
export interface CommandDetail { name: string; description: string; body: string; scope: string; editable: boolean; file: string }
export interface McpRow {
  name: string; scope: 'user' | 'project' | 'bundled'; file: string; command: string; args: string[]; env: Record<string, string>; cwd: string | null;
  overridden: boolean; disabled?: boolean; status: { state: 'connecting' | 'ready' | 'failed'; error: string | null; tools: number } | null;
}
export interface HookRow { id: string; event: string; matcher: string; command: string; timeout: number | null; scope: string; file: string; known: boolean; editable: boolean; deletable: boolean }
export type ManageScope = 'user' | 'project';
export interface SkillInfo { name: string; description: string; scope: string; editable: boolean; dir: string; file: string }
/** One skill's full SKILL.md: the frontmatter fields plus the markdown body. */
export interface SkillDetail { name: string; description: string; body: string; scope: string; editable: boolean; file: string }

/** running: the version this server process loaded. version: what is on disk now (differs after an update, until the restart). */
export interface UpdateInfo { available: boolean | null; version: string | null; running: string | null; restartPending: boolean; restartable: boolean }
export interface UpdateResult { ok: boolean; from: string; to: string; changed: boolean; warnings: string[]; error?: string; code?: string; hint?: string; restartPending: boolean; restartable: boolean; turnsRunning: boolean }
export interface Project { cwd: string; cwdShort: string; name: string; updated: string | null; sessions: number }
export interface ModelInfo { spec: string; id: string; provider: string; context: number | null; vision: boolean; tools: boolean }
export interface ModelGroup { id: string; name: string; local: boolean; models: ModelInfo[] }
/** What a message carries besides its text: uploaded files by id (see uploadFile). The older
 *  inline forms (base64 images, dropped text files) still work. */
export interface Attachments { uploads?: string[]; images?: { name: string; mime: string; data: string }[]; files?: { name: string; text: string }[] }

/** What the server found in an uploaded file. kind: text, image, pdf, docx, xlsx, pptx, zip, audio, video or binary. */
export interface UploadInfo { id: string; name: string; size: number; mime: string; kind: string; info: string; note: string | null; pages: number | null }

export interface SavedSession { id: string; title: string; updated: string; model: string; messageCount: number }

export type Preview =
  | { kind: 'path'; path: string }
  | { kind: 'search'; pattern: string; path: string; glob: string | null }
  | { kind: 'write'; path: string; exists: boolean; startLine: number; lines: string[]; total: number }
  | { kind: 'append'; path: string; startLine: number; lines: string[]; total: number }
  | { kind: 'edit'; path: string; hunks: { startLine: number; old: string; new: string }[] }
  | { kind: 'move'; from: string; to: string }
  | { kind: 'command'; command: string; note: string | null; reason?: string | null }
  | { kind: 'url'; url: string }
  | { kind: 'query'; query: string };

export interface Option { id: string; label: string; feedback?: boolean }

export interface PermissionRequest {
  type: 'permission_request'; id: string; tool: string; kind: string; title: string;
  preview: Preview | null; question: string; subject: string | null; options: Option[];
  /** Set when a Cavalry general or Infantry soldier is asking. */
  agent?: { id: string; rank: AgentRank; description: string };
}
export interface PlanRequest { type: 'plan_request'; id: string; planMarkdown: string; file: string | null; options: Option[] }
export interface QuestionOption { label: string; description?: string }
export interface Question { question: string; header: string; multiSelect: boolean; options: QuestionOption[] }
/** The agent's ask_user tool: 1-4 questions, each with options (an "Other" free-text answer is always added by the UI). */
export interface QuestionRequest { type: 'question_request'; id: string; questions: Question[] }
export interface QuestionAnswer { selected: string[]; other: string | null }
export type QuestionReply = { answers: QuestionAnswer[] } | { cancelled: true };
export type ApprovalRequest = PermissionRequest | PlanRequest | QuestionRequest;

export interface Todo { content: string; status: 'pending' | 'in_progress' | 'completed' }

/** Structured data some tools add to their result, for display (see src/tools.js). */
export type ToolDisplay =
  | { kind: 'edit'; path: string; added: number; removed: number; hunks: { startLine: number; old: string; new: string }[] }
  | { kind: 'write'; path: string; created: boolean; lines: number; preview: string[] }
  | { kind: 'append'; path: string; startLine: number; lines: number; preview: string[] }
  | { kind: 'move'; from: string; to: string; references: number }
  | { kind: 'command'; command: string; exitCode: number }
  | { kind: 'check'; command: string; exitCode: number; attempt: number; maxAttempts: number; auto?: boolean }
  | { kind: 'screenshot'; target: string; shots: { width: number; path: string }[] }
  | { kind: 'todos'; todos: Todo[] };

export interface TurnStats { requests?: number; inTokens?: number; outTokens?: number; cachedTokens?: number; ms?: number; interrupted?: boolean; abandoned?: boolean; retries?: number }

/** Every event carries seq (order) and at (server time, ms); events from inside an agent carry agent. */
export type AgentEvent = { seq: number; at: number; agent?: AgentTag } & (
  | { type: 'turn_start'; text: string; notes: string[]; expanded: string | null }
  | { type: 'turn_end'; stats: TurnStats }
  | { type: 'turn_error'; message: string }
  | { type: 'request_start'; step: number }
  | { type: 'thinking_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | { type: 'tool_delta'; name: string; path?: string; chars: number }
  | { type: 'reply_end' }
  | { type: 'assistant'; content: string; tool_calls?: unknown[]; usage?: unknown; finishReason?: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; summary: string; isError?: boolean; content?: string; display?: ToolDisplay }
  | { type: 'retry'; seconds: number; reason: string }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'compacted'; before: number; after: number }
  | { type: 'mode'; mode: Mode }
  | { type: 'model'; model: string }
  | { type: 'request_closed'; id: string; choice: string }
  | { type: 'rewound'; label: string; turns: number; files: string[]; moved: number; skipped: string[] }
  /** A user message was edited (screen 21): the conversation rewound to just before it. */
  | { type: 'edited'; userIndex: number; turns: number; files: string[]; skipped: string[] }
  | { type: 'busy'; what: string | null }
  /** The page fell behind the server's replay buffer: drop the transcript, a full replay follows. */
  | { type: 'transcript_reset' }
  | { type: 'title'; title: string }
  | { type: 'btw_start'; id: string; question: string }
  | { type: 'btw_delta'; id: string; text: string }
  | { type: 'btw_end'; id: string; error?: string | null; stopped?: boolean }
  | { type: 'agent_start'; id: string; rank: AgentRank; agentType: string; description: string; parentId: string | null; callId: string | null; files: string[]; access: 'read' | 'write'; model: string; prompt?: string }
  | { type: 'agent_status'; id: string; state: AgentState; step: number; requests: number }
  | { type: 'agent_end'; id: string; state: AgentState; report: string | null; changedFiles: string[]; stats: AgentStats | null }
  | ({ type: 'rate' } & RateState)
  | PermissionRequest
  | PlanRequest
  | QuestionRequest
);

/** An app that runs models on this computer. tools: null when it doesn't say. */
export interface LocalApp { id: string; name: string; running: boolean; models: { id: string; spec: string; tools: boolean | null; context: number | null }[] }

export interface ProviderInfo {
  id: string; name: string; local: boolean; needsKey: boolean; site: string | null;
  hasKey: boolean; maskedKey: string | null; saved: boolean; fromEnvironment: boolean; search: boolean;
}
export interface CommandInfo { name: string; description: string; kind: 'builtin' | 'command' | 'skill'; scope: string | null }
export interface FileSuggestion { name: string; dir: boolean; lines: number | null }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// ── Token ───────────────────────────────────────────────────────────────────
let token: string | null = null;
let firstFolder: string | null = null;

/**
 * Read the token from the URL fragment once, then clear it from the address bar. A second
 * `h-chat web` in another folder opens the running server with `&cwd=<that folder>` too.
 */
export function takeTokenFromUrl(loc: Location = window.location, hist: History = window.history): boolean {
  const params = new URLSearchParams(loc.hash.replace(/^#/, ''));
  const t = params.get('token');
  if (t) {
    token = t;
    firstFolder = params.get('cwd') || null;
    hist.replaceState(null, '', loc.pathname + loc.search);
  }
  return !!token;
}
/** The folder the opening link asked for, if any (else the server's own folder). */
export const startFolder = () => firstFolder;
export const hasToken = () => !!token;
/** For tests and the desktop shell, which hands over the token (and the folder to open) directly. */
export function setToken(t: string | null, folder: string | null = null) { token = t; firstFolder = folder; }

/** What to call the local server when it can't be reached. */
const LOST = desktop ? 'Lost the connection to the HieriesCode engine. It restarts by itself; try again in a moment.' : 'Lost the connection to h-chat web. Is it still running?';

// ── Requests ────────────────────────────────────────────────────────────────
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!token) throw new ApiError(401, 'No token. Open HieriesCode from the link that "h-chat web" printed.');
  const headers: Record<string, string> = { [TOKEN_HEADER]: token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  } catch {
    throw new ApiError(0, LOST);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `Request failed (${res.status}).`);
  return data as T;
}

const enc = encodeURIComponent;
/** Query string for a call scoped to a session's folder (project-level commands, servers, hooks). */
const q = (sid?: string, extra?: string) => { const p = [extra, sid ? `session=${enc(sid)}` : ''].filter(Boolean).join('&'); return p ? `?${p}` : ''; };

export const api = {
  health: () => call<{ ok: boolean; cwd: string }>('GET', '/api/health'),
  listSessions: (cwd?: string | null) => call<{ cwd: string; open: SessionInfo[]; saved: SavedSession[] }>('GET', `/api/sessions${cwd ? `?cwd=${enc(cwd)}` : ''}`),
  createSession: (opts: { resume?: string; model?: string; mode?: Mode; cwd?: string | null } = {}) => call<SessionInfo>('POST', '/api/sessions', opts),
  projects: () => call<{ projects: Project[] }>('GET', '/api/projects'),
  renameSession: (id: string, title: string, cwd?: string | null) => call<{ ok: true; title: string }>('POST', `/api/sessions/${enc(id)}/rename`, { title, cwd: cwd ?? undefined }),
  deleteSession: (id: string, cwd?: string | null) => call<{ ok: true }>('DELETE', `/api/sessions/${enc(id)}${cwd ? `?cwd=${enc(cwd)}` : ''}`),
  models: (sessionId: string) => call<{ current: string | null; groups: ModelGroup[] }>('GET', `/api/models?session=${enc(sessionId)}`),
  providerModels: (providerId: string) => call<{ models: ModelInfo[] }>('GET', `/api/providers/${enc(providerId)}/models`),
  compact: (id: string, instructions = '') => call<{ before: number | null; after: number | null; summary: SessionInfo }>('POST', `/api/sessions/${enc(id)}/compact`, { instructions }),
  turns: (id: string) => call<{ turns: RewindTurn[] }>('GET', `/api/sessions/${enc(id)}/turns`),
  rewind: (id: string, turn: number, force = false) => call<{ files: string[]; deleted: string[]; skipped: string[]; turns: number }>('POST', `/api/sessions/${enc(id)}/rewind`, { turn, force }),
  /** Edit a user message (screen 21): rewinds the conversation to just before it; send the new text after. */
  editMessage: (id: string, index: number, text: string, force = false) =>
    call<{ ok: true; turns: number; files: string[]; skipped: string[] }>('POST', `/api/sessions/${enc(id)}/edit`, { index, text, force }),
  btw: (id: string, question: string) => call<{ id: string }>('POST', `/api/sessions/${enc(id)}/btw`, { question }),
  btwStop: (id: string) => call<{ ok: true }>('POST', `/api/sessions/${enc(id)}/btw/stop`, {}),
  settings: () => call<UserSettings>('GET', '/api/settings'),
  saveSettings: (patch: Partial<Omit<UserSettings, 'file'>>) => call<UserSettings>('PUT', '/api/settings', patch),
  customCommands: (sid?: string) => call<{ commands: CommandRow[] }>('GET', `/api/custom-commands${q(sid)}`),
  customCommand: (name: string, sid?: string) => call<{ command: CommandDetail }>('GET', `/api/commands/${enc(name)}${q(sid)}`),
  createCommand: (c: { name: string; description: string; body: string; scope: ManageScope }, sid?: string) => call<{ command: { name: string } }>('POST', `/api/commands${q(sid)}`, c),
  updateCommand: (name: string, c: { description: string; body: string }, sid?: string) => call<{ ok: true }>('PUT', `/api/commands/${enc(name)}${q(sid)}`, c),
  deleteCommand: (name: string, sid?: string) => call<{ ok: true }>('DELETE', `/api/commands/${enc(name)}${q(sid)}`),
  mcpServers: (sid?: string) => call<{ servers: McpRow[]; files: Record<ManageScope, string> }>('GET', `/api/mcp${q(sid)}`),
  createMcp: (m: { name: string; scope: ManageScope; command: string; args: string[]; env: Record<string, string> }, sid?: string) => call<{ server: { name: string } }>('POST', `/api/mcp${q(sid)}`, m),
  updateMcp: (name: string, m: { scope: ManageScope; command: string; args: string[]; env: Record<string, string> }, sid?: string) => call<{ server: { name: string } }>('PUT', `/api/mcp/${enc(name)}${q(sid)}`, m),
  setBundledMcp: (name: string, enabled: boolean, sid?: string) => call<{ ok: true }>('PUT', `/api/mcp/${enc(name)}/enabled${q(sid)}`, { enabled }),
  deleteMcp: (name: string, scope: ManageScope, sid?: string) => call<{ ok: true }>('DELETE', `/api/mcp/${enc(name)}${q(sid, `scope=${scope}`)}`),
  hooks: (sid?: string) => call<{ hooks: HookRow[]; events: string[]; files: Record<ManageScope, string> }>('GET', `/api/hooks${q(sid)}`),
  createHook: (h: { event: string; matcher: string; command: string; timeout: number | null; scope: ManageScope }, sid?: string) => call<{ hook: { id: string } }>('POST', `/api/hooks${q(sid)}`, h),
  updateHook: (id: string, h: { matcher: string; command: string; timeout: number | null }, sid?: string) => call<{ ok: true }>('PUT', `/api/hooks/${enc(id)}${q(sid)}`, h),
  deleteHook: (id: string, sid?: string) => call<{ ok: true }>('DELETE', `/api/hooks/${enc(id)}${q(sid)}`),
  skills: (sessionId?: string) => call<{ skills: SkillInfo[] }>('GET', `/api/skills${sessionId ? `?session=${enc(sessionId)}` : ''}`),
  skill: (name: string) => call<{ skill: SkillDetail }>('GET', `/api/skills/${enc(name)}`),
  createSkill: (s: { name: string; description: string; body: string }) => call<{ skill: SkillInfo }>('POST', '/api/skills', s),
  updateSkill: (name: string, s: { description: string; body: string }) => call<{ skill: SkillInfo }>('PUT', `/api/skills/${enc(name)}`, s),
  deleteSkill: (name: string) => call<{ ok: true }>('DELETE', `/api/skills/${enc(name)}`),
  agentTypes: (sessionId?: string) => call<{ types: AgentTypeInfo[]; folders: { scope: string; dir: string }[]; limits: { maxCavalry: number; maxInfantry: number; maxAgentsPerTurn: number } }>('GET', `/api/agent-types${sessionId ? `?session=${enc(sessionId)}` : ''}`),
  stopAgent: (id: string, agentId: string) => call<{ ok: true }>('POST', `/api/sessions/${enc(id)}/agents/${enc(agentId)}/stop`, {}),
  deleteUpload: (uploadId: string) => call<{ ok: true }>('DELETE', `/api/uploads/${enc(uploadId)}`),
  /** check=false skips the (slow) look for a newer version: a cheap poll for the running version. */
  update: (check = true) => call<UpdateInfo>('GET', check ? '/api/update' : '/api/update?check=0'),
  runUpdate: () => call<UpdateResult>('POST', '/api/update'),
  setSettings: (id: string, settings: { effort?: string | null; thinking?: boolean }) => call<SessionInfo>('POST', `/api/sessions/${enc(id)}/settings`, settings),
  getSession: (id: string) => call<SessionInfo>('GET', `/api/sessions/${enc(id)}`),
  prompt: (id: string, text: string, attachments: Attachments = {}) => call<{ ok: true }>('POST', `/api/sessions/${enc(id)}/prompt`, { text, ...attachments }),
  answer: (id: string, requestId: string, choice: string, feedback = '') =>
    call<{ ok: true }>('POST', `/api/sessions/${enc(id)}/answer`, { id: requestId, choice, feedback }),
  /** Answer an ask_user request. The body shape lives only here, so it is easy to adjust to the server. */
  answerQuestion: (id: string, requestId: string, reply: QuestionReply) =>
    call<{ ok: true }>('POST', `/api/sessions/${enc(id)}/answer`, { id: requestId, ...reply }),
  interrupt: (id: string, force = false) => call<{ ok: true; stopped: boolean }>('POST', `/api/sessions/${enc(id)}/interrupt`, { force }),
  setMode: (id: string, mode: Mode) => call<SessionInfo>('POST', `/api/sessions/${enc(id)}/mode`, { mode }),
  setModel: (id: string, model: string) => call<SessionInfo>('POST', `/api/sessions/${enc(id)}/model`, { model }),
  files: (q: string, sessionId?: string) => call<{ files: FileSuggestion[] }>('GET', `/api/files?q=${enc(q)}${sessionId ? `&session=${enc(sessionId)}` : ''}`),
  commands: (sessionId?: string) => call<{ commands: CommandInfo[] }>('GET', `/api/commands${sessionId ? `?session=${enc(sessionId)}` : ''}`),
  providers: () => call<{ providers: ProviderInfo[] }>('GET', '/api/providers'),
  /** Sends the key once. The caller must not keep it afterwards; the reply only has the masked form. */
  putKey: (providerId: string, key: string) =>
    call<{ id: string; name: string; hasKey: boolean; maskedKey: string; saved: boolean }>('PUT', `/api/providers/${enc(providerId)}/key`, { key }),
  localModels: () => call<{ apps: LocalApp[] }>('GET', '/api/local-models'),
  /** Starts "Sign in with OpenRouter"; open the address in the browser, then ask signInState until it ends. */
  signIn: () => call<{ url: string }>('POST', '/api/openrouter-sign-in', {}),
  signInState: () => call<{ state: 'none' | 'waiting' | 'done' | 'failed'; error: string | null }>('GET', '/api/openrouter-sign-in'),
  cancelSignIn: () => call<{ ok: true }>('DELETE', '/api/openrouter-sign-in'),
  consent: () => call<{ online: boolean }>('GET', '/api/consent'),
  setConsent: (online: boolean) => call<{ online: boolean }>('PUT', '/api/consent', { online }),
  /** Deletes conversations, attachments and keys. left: folders with files still in use. */
  deleteData: () => call<{ ok: true; left: string[] }>('DELETE', '/api/data'),
  deleteKey: (providerId: string) =>
    call<{ id: string; removed: boolean; hasKey: boolean; maskedKey: string | null }>('DELETE', `/api/providers/${enc(providerId)}/key`),
};

// ── Uploads ─────────────────────────────────────────────────────────────────
/**
 * Upload one file of any kind as raw bytes. onProgress gets 0…1. Returns the request and a function
 * that cancels it. (XMLHttpRequest, because fetch can't report upload progress.)
 */
export function uploadFile(file: File, onProgress: (share: number) => void = () => {}): { done: Promise<UploadInfo>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const done = new Promise<UploadInfo>((resolve, reject) => {
    if (!token) { reject(new ApiError(401, 'No token. Open HieriesCode from the link that "h-chat web" printed.')); return; }
    xhr.open('POST', '/api/uploads');
    xhr.setRequestHeader(TOKEN_HEADER, token);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name || 'file'));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data: unknown = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) { onProgress(1); resolve(data as UploadInfo); }
      else reject(new ApiError(xhr.status, (data as { error?: string }).error ?? `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new ApiError(0, LOST));
    xhr.onabort = () => reject(new ApiError(0, 'Upload cancelled.'));
    xhr.send(file);
  });
  return { done, abort: () => xhr.abort() };
}

// ── Event stream ────────────────────────────────────────────────────────────
export type StreamStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

/**
 * Follow a session's events. Reconnects on its own and asks only for events it hasn't seen, so a
 * dropped connection loses nothing. Returns a function that stops it.
 */
export function subscribe(sessionId: string, onEvent: (e: AgentEvent) => void, onStatus: (s: StreamStatus) => void = () => {}): () => void {
  const ctl = new AbortController();
  let lastSeq = 0;
  let delay = 500;

  const run = async () => {
    while (!ctl.signal.aborted) {
      onStatus(lastSeq ? 'reconnecting' : 'connecting');
      try {
        const res = await fetch(`/api/events?session=${enc(sessionId)}`, {
          headers: { [TOKEN_HEADER]: token ?? '', ...(lastSeq ? { 'Last-Event-ID': String(lastSeq) } : {}) },
          signal: ctl.signal,
          cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403 || res.status === 404) { onStatus('closed'); return; }
        if (!res.ok || !res.body) throw new Error(`events ${res.status}`);
        onStatus('open');
        delay = 500;
        await readEvents(res.body, (e) => { if (e.seq > lastSeq) { lastSeq = e.seq; onEvent(e); } });
      } catch {
        if (ctl.signal.aborted) break;
      }
      if (ctl.signal.aborted) break;
      if (lastSeq) onStatus('reconnecting'); // say so now, not only when the next try starts
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 5000);
    }
    onStatus('closed');
  };
  void run();
  return () => ctl.abort();
}

/** Parse a Server-Sent Events body. Exported for tests. */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (e: AgentEvent) => void): Promise<void> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data) continue;
      try { onEvent(JSON.parse(data) as AgentEvent); } catch { /* skip a malformed event */ }
    }
  }
}
