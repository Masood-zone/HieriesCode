// A small supervisor for `h-chat web`. The parent process keeps running and spawns the real server
// as a child; when the child exits with RESTART_CODE (after an update) it starts a fresh one on the
// same port with the same token, so the open page just reconnects and new sessions run the new code.
// Crashes are retried with a growing delay, and given up after too many in a row.
import { spawn } from 'node:child_process';

export const RESTART_CODE = 75;
/** Set in the child's environment so it knows it can ask the parent for a restart. */
export const CHILD_ENV = 'HIERIES_WEB_CHILD';

/**
 * superviseWeb({ script, args, env, token, port }) → Promise<exit code>.
 * Options for tests: spawnFn, backoffMs (base delay), maxCrashes, crashWindowMs, onSpawn(child).
 * The child may send { type: 'ready', port } over IPC; later runs reuse that port.
 */
export function superviseWeb({
  script, args = [], env = process.env, port = null, token,
  execArgv = [], spawnFn = spawn, backoffMs = 500, maxCrashes = 5, crashWindowMs = 60_000,
  log = () => {}, onSpawn = () => {}, signalTarget = process,
} = {}) {
  return new Promise((resolve) => {
    let child = null;
    let stopping = false;
    let crashes = [];
    let usePort = port;
    let first = true;

    const forward = (sig) => () => {
      if (stopping) return;
      stopping = true;
      if (child) { try { child.kill(sig); } catch { /* gone */ } } else finish(0);
    };
    const onInt = forward('SIGINT'), onTerm = forward('SIGTERM');
    signalTarget.on('SIGINT', onInt);
    signalTarget.on('SIGTERM', onTerm);
    const finish = (code) => {
      signalTarget.off('SIGINT', onInt);
      signalTarget.off('SIGTERM', onTerm);
      resolve(code);
    };

    const start = () => {
      const childArgs = [...execArgv, script, ...args.filter((a, i, all) => !(usePort != null && (a === '--port' || all[i - 1] === '--port')))];
      if (usePort != null) childArgs.push('--port', String(usePort));
      const childEnv = { ...env, [CHILD_ENV]: '1', HIERIES_WEB_TOKEN: token, ...(first ? {} : { HIERIES_WEB_RESTARTED: '1' }) };
      first = false;
      const startedAt = Date.now();
      let ready = false;
      child = spawnFn(process.execPath, childArgs, { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: childEnv });
      onSpawn(child);
      child.on('message', (m) => { if (m?.type === 'ready' && Number.isInteger(m.port)) { usePort = m.port; ready = true; } });
      child.on('error', (e) => log(`could not start the server: ${e.message}`));
      child.on('exit', (code, sig) => {
        child = null;
        if (stopping) return finish(code ?? 0);
        const now = Date.now();
        if (code === RESTART_CODE) {
          crashes = crashes.filter((t) => now - t < 10_000);
          crashes.push(now);
          if (crashes.length > maxCrashes) { log('the server keeps restarting; giving up.'); return finish(1); }
          log('restarting the server with the update…');
          return setTimeout(start, 0);
        }
        if (code === 0) return finish(0); // stopped on purpose
        if (!ready) return finish(code ?? 1); // never came up (bad flag, port refused): retrying would not help
        crashes = crashes.filter((t) => now - t < crashWindowMs);
        if (now - startedAt > crashWindowMs / 2) crashes = []; // it ran a while: not a crash loop
        crashes.push(now);
        if (crashes.length > maxCrashes) { log(`the server crashed ${crashes.length} times in a row; giving up.`); return finish(code ?? 1); }
        const delay = backoffMs * 2 ** (crashes.length - 1);
        log(`the server stopped (${sig ?? 'code ' + code}); restarting in ${Math.round(delay / 100) / 10}s…`);
        setTimeout(() => { if (!stopping) start(); else finish(code ?? 1); }, delay);
      });
    };
    start();
  });
}
