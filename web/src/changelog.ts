// What changed in each release: shown in the Changelog dialog (Settings → What's new, and once
// after an update). Newest first. "added" is new; "updated" is something that already existed.
export interface Release { version: string; date: string; summary: string; added: string[]; updated: string[] }

export const CHANGELOG: Release[] = [
  {
    version: '2.14.1', date: '2026-12-31',
    summary: 'HieriesCode has a website: hieriescodesite.vercel.app.',
    added: [],
    updated: ['The README and the npm page link to the new website and docs.'],
  },
  {
    version: '2.14.0', date: '2026-12-21',
    summary: 'Pasting images no longer ends in "503 Service Unavailable".',
    added: [
      'Images are scaled down before they are sent: at most 1568 px on the longer side, re-encoded, and cached. Your file is not changed. Requests with screenshots or photos are many times smaller.',
      'visionModel: a vision model (NVIDIA Nemotron VL by default) describes images in text for models that can\'t read them, once per image. render_page screenshots are described too.',
    ],
    updated: [
      'If a request with images fails (for example a 503 from NVIDIA NIM), it is retried once instead of up to seven times, then sent with image descriptions, and that model gets descriptions for the rest of the session.',
      'Only the 8 most recent images are sent as pictures; older ones are named with their path, so long conversations with many screenshots stay small.',
      'Videos stay attached by path, so the agent can use its tools on them; they are never sent as pictures.',
    ],
  },
  {
    version: '2.13.1', date: '2026-12-21',
    summary: 'Long conversations no longer stop with a "prompt is longer than the maximum model length" error.',
    added: [],
    updated: [
      'When NVIDIA NIM (or another vLLM-based server) says the conversation is too long, the agent now compacts it and tries again instead of stopping. It also keeps the real context size the error reports.',
      'The context meter is closer to the truth: it learns how many tokens your model really counts, includes pasted images, screenshots and attached documents, and leaves room for the model\'s reply.',
      'If the summary written during compaction is itself too long for the model, it is retried with a shorter transcript instead of giving up.',
    ],
  },
  {
    version: '2.13.0', date: '2026-12-21',
    summary: 'Works like a senior engineer: understands first, checks its work, and looks at what it builds.',
    added: [
      'render_page: the agent opens your page in a browser at phone, tablet and desktop widths, looks at the screenshots, fixes what it sees and checks again. Screenshots show in the chat. Uses Playwright if it is installed; nothing new to install otherwise.',
      'A check after every change: with no verifyCommand set, the agent runs what applies to the files it changed (the type-check for TypeScript, your test script for code, nothing for docs) and fixes failures. "verifyCommand": false turns it off.',
      'A short self-review before the agent finishes a bigger change: everything asked done, nothing extra, no debug leftovers, and a summary that says what was and wasn\'t verified. "selfReview": false turns it off.',
    ],
    updated: [
      'Engineering judgment in every session: read the surrounding code and match the project, make the smallest change that solves it, decide small unknowns and say what it assumed, and explain instead of "fixing" code that is already right.',
      'Debugging: reproduce first, one hypothesis at a time, fix the cause rather than the symptom. When the agent repeats a failing step it is told to stop and try a different approach.',
      'When an edit can\'t find its text, the agent is shown the closest lines in the file, so it gets it right on the next try.',
      'The frontend-design playbook now covers the states people forget (loading, empty, error, long text, disabled, focus) and reuses your project\'s components first.',
    ],
  },
  {
    version: '2.12.0', date: '2026-12-20',
    summary: "What's new on the home page.",
    added: [
      "What's new: the home page now shows the latest release's changes after an update, with a link to the full changelog.",
    ],
    updated: [],
  },
  {
    version: '2.11.0', date: '2026-12-20',
    summary: 'The context7 agent: answers from live documentation.',
    added: [
      'The context7 agent: answers library and framework questions from up-to-date documentation instead of memory. Ships with the Context7 MCP server (bundled, can be turned off in Settings).',
    ],
    updated: [],
  },
  {
    version: '2.10.0', date: '2026-12-20',
    summary: 'A cleaner conversation, and a place to see what changed.',
    added: [
      'Changelog: a dialog listing what each release added and updated. Open it from Settings, or it shows once after an update.',
    ],
    updated: [
      'Terminal commands now fold into one collapsed "Ran a command" row (or "Ran 3 commands") instead of filling the chat. Open it to see each command and its output.',
      'A command waiting on your approval, or one that is still running, stays visible so you never miss the question.',
    ],
  },
  {
    version: '2.9.0', date: '2026-12-18',
    summary: 'Manage commands, MCP servers and hooks from Settings.',
    added: [
      'Settings tabs for Commands, MCP servers and Hooks: create, edit and delete them.',
      'Bundled commands /commit, /finish, /todo and /cv, and the computer-vision-engineer agent.',
      'A bundled filesystem MCP server, with an On/Off switch in Settings.',
      'A collapsible, resizable sidebar (Ctrl/Cmd+B).',
    ],
    updated: ['Open sessions pick up command, MCP and hook changes straight away.'],
  },
  {
    version: '2.8.0', date: '2026-12-15',
    summary: 'Questions from the agent, and smoother updates.',
    added: [
      'ask_user: the agent can ask you multiple-choice questions and wait for the answer, in the terminal and on the web.',
      '/update in the CLI, and "Update now" with an automatic restart in h-chat web.',
    ],
    updated: [],
  },
  {
    version: '2.7.4', date: '2026-12-12',
    summary: 'Claude-style agents and commands.',
    added: [
      'Agent types are read from .claude/agents, and called with /name.',
      'MCP servers, Claude-style commands and settings, and a component installer.',
    ],
    updated: [],
  },
];

declare const __APP_VERSION__: string | undefined;
/** The version this web build was made from. */
export const BUILD_VERSION: string | null = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : null;

const SEEN_KEY = 'hieries.changelogSeen';
/** Should the changelog open by itself? Once per version, and never on a first visit. */
export function hasUnseenRelease(current = BUILD_VERSION): boolean {
  if (!current) return false;
  try {
    const seen = localStorage.getItem(SEEN_KEY);
    if (seen === null) { localStorage.setItem(SEEN_KEY, current); return false; }
    return seen !== current && CHANGELOG.some((r) => r.version === current);
  } catch { return false; }
}
/** Remember the reader has seen this version's changes. */
export function markReleaseSeen(current = BUILD_VERSION) {
  try { if (current) localStorage.setItem(SEEN_KEY, current); } catch { /* private mode */ }
}
