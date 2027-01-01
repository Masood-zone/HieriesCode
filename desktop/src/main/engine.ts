// Starts the agent's server in a utilityProcess and keeps it running. After a crash it comes back on
// the same port with the same token, so the open page reconnects by itself.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { Activity, RecentSession } from '../shared/types.js';
import { hasFire, paths } from './paths.js';
import { readState, saveState } from './store.js';
import { loadKeys, saveKeys, type Keys } from './vault.js';

/** Bundled tool servers that download a package with npx when they start: off until the user turns them on. */
const OPT_IN_SERVERS = ['filesystem', 'context7'];
/** The Store package's folder rules, which the agent and the user would otherwise only notice as missing files. */
const STORE_NOTE = `# Running inside the Windows Store package
Commands you run here share the package's private copy of AppData. New files or folders created directly under %APPDATA% or %LOCALAPPDATA% are only visible to HieriesCode, not to the user's own terminal or other programs. Everything else (the project, the home folder, other drives) is normal. If a task needs something new under AppData that other programs must see, tell the user and give them the command to run in their own terminal.`;

const FIRE_NOTE = `# Exact calculations
The fire tools run small programs in the Fire language, with no access to files or the network. When a task needs exact arithmetic, dates or a check over data you already have, prefer fire_run over working it out yourself. Read fire_guide first: Fire is not JavaScript or Python.`;

type HostMessage =
  | { type: 'ready'; port: number }
  | { type: 'failed'; message: string }
  | { type: 'log'; text: string }
  | { type: 'activity'; sessions: Activity[] }
  | { type: 'recent'; sessions: RecentSession[] }
  | { type: 'save-keys'; keys: Keys }
  | { type: 'save-online'; online: boolean }
  | { type: 'erased' };

const MAX_CRASHES = 5;
const CRASH_WINDOW_MS = 60_000;
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 3_000;

interface EngineEvents {
  /** It crashed and is being restarted. */
  down: [];
  /** It serves again; moved: on another port. */
  up: [{ moved: boolean }];
  /** It kept crashing, so it stays down. */
  dead: [message: string];
  activity: [Activity[]];
  recent: [RecentSession[]];
}

export class Engine extends EventEmitter<EngineEvents> {
  readonly token = crypto.randomBytes(32).toString('base64url');
  port = 0;
  private child: UtilityProcess | null = null;
  private stopping = false;
  private crashes: number[] = [];

  constructor(private readonly cwd: string) { super(); }

  get origin(): string { return `http://127.0.0.1:${this.port}`; }

  /** Resolves when the server answers; rejects when it can't start. */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(paths.engineHost, [], { serviceName: 'HieriesCode engine', stdio: 'pipe', cwd: this.cwd });
      this.child = child;
      let ready = false;
      const timer = setTimeout(() => { reject(new Error('The engine did not start in time.')); child.kill(); }, START_TIMEOUT_MS);
      child.stdout?.on('data', (d: Buffer) => process.stdout.write(d));
      child.stderr?.on('data', (d: Buffer) => process.stderr.write(d));
      child.on('message', (m: HostMessage) => {
        if (m.type === 'log') console.log(`engine: ${m.text}`);
        if (m.type === 'activity') this.emit('activity', m.sessions);
        if (m.type === 'recent') this.emit('recent', m.sessions);
        if (m.type === 'save-keys') {
          let error: string | undefined;
          try { saveKeys(m.keys); } catch (e) { error = e instanceof Error ? e.message : String(e); }
          child.postMessage({ type: 'keys-saved', error });
        }
        if (m.type === 'save-online') saveState({ online: m.online });
        if (m.type === 'erased') saveState({ lastFolder: undefined });
        if (m.type === 'failed') { clearTimeout(timer); reject(new Error(m.message)); }
        if (m.type === 'ready') {
          ready = true;
          clearTimeout(timer);
          this.port = m.port;
          if (readState().port !== m.port) saveState({ port: m.port });
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (!ready) { reject(new Error(`The engine stopped while starting (code ${code}).`)); return; }
        if (!this.stopping) void this.recover();
      });
      child.postMessage({
        type: 'start', engineDir: paths.engineDir, webDir: paths.webDir,
        port: this.port || readState().port || 0, token: this.token, cwd: this.cwd,
        keys: loadKeys(), online: readState().online === true, note: [process.windowsStore && STORE_NOTE, hasFire() && FIRE_NOTE].filter(Boolean).join('\n\n'),
        mcp: { optIn: OPT_IN_SERVERS, servers: hasFire() ? { fire: { command: paths.fire, args: ['mcp'] } } : {} },
      });
    });
  }

  stopTurn(id: string): void { this.child?.postMessage({ type: 'stop-turn', id }); }

  private async recover(): Promise<void> {
    this.emit('down');
    this.emit('activity', []); // its replies died with it
    const before = this.port;
    for (;;) {
      const now = Date.now();
      this.crashes = [...this.crashes.filter((t) => now - t < CRASH_WINDOW_MS), now];
      if (this.crashes.length > MAX_CRASHES) { this.emit('dead', 'The engine keeps stopping.'); return; }
      await new Promise((r) => setTimeout(r, 300 * 2 ** (this.crashes.length - 1)));
      if (this.stopping) return;
      try { await this.start(); } catch (e) { console.error('engine restart failed:', e); continue; }
      this.emit('up', { moved: this.port !== before });
      return;
    }
  }

  /** Ask it to close (which stops running replies and their commands), then make sure it is gone. */
  stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => child.kill(), STOP_TIMEOUT_MS);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.postMessage({ type: 'stop' });
    });
  }
}
