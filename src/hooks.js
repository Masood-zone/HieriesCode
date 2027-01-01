// Hooks: shell commands that run at points in the agent loop, configured in settings.json:
//
//   "hooks": {
//     "PreToolUse":  [{ "matcher": "run_command|Bash", "command": "node .hierieschat/hooks/check.js" }],
//     "PostToolUse": [{ "matcher": "write_file|edit_file", "command": "npx prettier --write ." }],
//     "UserPromptSubmit": [{ "command": "echo Today is %DATE%" }],
//     "SessionStart": [{ "command": "git status --short" }],
//     "Stop": [{ "command": "echo done >> .hierieschat/log.txt" }]
//   }
//
// Each command receives a JSON description of the event on stdin.
//   exit 0  → OK. For SessionStart / UserPromptSubmit, stdout is added to the model's context.
//   exit 2  → block: the prompt or tool call is refused and stderr is shown to the model/user.
//   other   → the hook failed; a warning is shown and the action goes ahead.
import { spawn } from 'node:child_process';
import { commandEnv } from './auth.js';

export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];

function matches(matcher, names) {
  if (!matcher || matcher === '*') return true;
  let re;
  try { re = new RegExp(`^(?:${matcher})$`, 'i'); } catch { return false; }
  return names.some((n) => n && re.test(n));
}

function runOne(command, input, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, env: { ...commandEnv(), HIERIES_PROJECT_DIR: cwd } });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { if (stdout.length < 50_000) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 50_000) stderr += d; });
    const timer = setTimeout(() => { stderr += `\n[hook timed out after ${timeoutMs / 1000}s]`; child.kill(); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
    child.stdin.on('error', () => { /* hook didn't read stdin */ });
    child.stdin.end(JSON.stringify(input));
  });
}

/**
 * Run every hook for `event` whose matcher fits. names: tool name and label, for tool events.
 * Returns { blocked, messages: string[], context: string[], warnings: string[] }.
 */
export async function runHooks(event, payload, { settings, cwd, sessionId, names = [] }) {
  const result = { blocked: false, messages: [], context: [], warnings: [] };
  const defs = settings?.hooks?.[event];
  if (!Array.isArray(defs) || !defs.length) return result;
  for (const def of defs) {
    if (names.length && !matches(def.matcher, names)) continue;
    // Accept both { command } and Claude-style { hooks: [{ type: "command", command }] }.
    const commands = def.hooks ? def.hooks.map((h) => h.command).filter(Boolean) : [def.command].filter(Boolean);
    for (const command of commands) {
      const r = await runOne(command, { hook_event_name: event, session_id: sessionId, cwd, ...payload }, cwd, (def.timeout ?? 60) * 1000);
      const outText = r.stdout.trim();
      if (r.code === 2) {
        result.blocked = true;
        result.messages.push((r.stderr.trim() || outText || `blocked by hook: ${command}`));
      } else if (r.code === 0) {
        // A hook may also answer with JSON: { "decision": "block", "reason": "…" }.
        let json = null;
        if (outText.startsWith('{')) { try { json = JSON.parse(outText); } catch { /* plain text */ } }
        if (json?.decision === 'block') { result.blocked = true; result.messages.push(json.reason || `blocked by hook: ${command}`); }
        else if (json?.additionalContext) result.context.push(String(json.additionalContext));
        else if (outText && (event === 'SessionStart' || event === 'UserPromptSubmit')) result.context.push(outText);
      } else {
        result.warnings.push(`${event} hook "${command}" failed (exit ${r.code})${r.stderr.trim() ? ': ' + r.stderr.trim().slice(0, 300) : ''}`);
      }
      if (result.blocked) return result;
    }
  }
  return result;
}
