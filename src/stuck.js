// Stuck detector: notices when the model is going round in circles within a turn and tells it to
// change approach. Two patterns:
//   - the same failing tool call (same tool, same arguments) made a second time;
//   - the same file edited and then read again three times with no passing check in between.
// The note goes on the tool result that completed the pattern, so the model sees it next. A
// passing check (a test/lint/build command, or the verify step) clears the history.

export const STUCK_NOTE = '<system-note>\nYou\'ve tried this twice. Stop. Re-read the error, state a new hypothesis in one sentence, and try a different approach, or ask the user (ask_user) if you need information only they have.\n</system-note>';
export const LOOP_NOTE = (file) => `<system-note>\nYou've edited and re-read ${file} three times without a passing check. Stop editing it. Re-read the original error, state a new hypothesis in one sentence (the cause may be somewhere else), then make one change and run the check.\n</system-note>`;

const EDIT_TOOLS = new Set(['edit_file', 'write_file', 'append_file']);
/** Commands that count as a check: a pass means the model is making progress. */
const CHECK_COMMAND = /\b(test|tests|vitest|jest|mocha|pytest|tsc|lint|eslint|build|check|cargo (?:test|check|build)|go (?:test|vet|build))\b/i;

/** JSON with sorted keys and trimmed strings, so trivially different arguments compare equal. */
export function normalizeArgs(args) {
  const norm = (v) => {
    if (typeof v === 'string') return v.trim().replace(/\s+/g, ' ');
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])]));
    return v;
  };
  try { return JSON.stringify(norm(args ?? {})); } catch { return String(args); }
}

export function createStuckDetector() {
  let failed = new Set(); // keys of calls that failed
  let edited = new Map(); // path -> { pending: edited since last read, cycles }

  const reset = () => { failed = new Set(); edited = new Map(); };

  /** Record one finished tool call. Returns a note to append to its result, or null. */
  function record(name, args, isError) {
    const key = `${name}:${normalizeArgs(args)}`;
    if (isError) {
      if (failed.has(key)) { failed.delete(key); return STUCK_NOTE; }
      failed.add(key);
      return null;
    }
    if (name === 'run_command' && CHECK_COMMAND.test(String(args?.command ?? ''))) { reset(); return null; }
    const file = typeof args?.path === 'string' ? args.path.replace(/^\.\//, '') : null;
    if (!file) return null;
    if (EDIT_TOOLS.has(name)) {
      const e = edited.get(file) ?? { pending: false, cycles: 0 };
      e.pending = true;
      edited.set(file, e);
    } else if (name === 'read_file') {
      const e = edited.get(file);
      if (e?.pending) {
        e.pending = false;
        e.cycles++;
        if (e.cycles >= 3) { edited.delete(file); return LOOP_NOTE(file); }
      }
    }
    return null;
  }

  return { record, reset };
}
