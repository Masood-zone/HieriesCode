// What changed in each release: shown in the Changelog dialog (Settings → What's new, and once
// after an update). Newest first. "added" is new; "updated" is something that already existed.
export interface Release { version: string; date: string; summary: string; added: string[]; updated: string[] }

export const CHANGELOG: Release[] = [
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
