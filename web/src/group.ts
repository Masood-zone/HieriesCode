// Arrange transcript items for display: split into turns, and fold runs of consecutive read-only
// tools (read_file, list_dir, search) into one "Explored…" row, as screen 02 shows. Runs of terminal
// commands fold into one collapsed "Ran a command" row the same way, so they never fill the chat.
import type { Item } from './transcript';

export type ToolItem = Extract<Item, { kind: 'tool' }>;

export type Block =
  | { kind: 'item'; key: string; item: Item }
  | { kind: 'explore'; key: string; tools: ToolItem[] }
  | { kind: 'commands'; key: string; tools: ToolItem[] };

export interface Turn { key: string; user: Extract<Item, { kind: 'user' }> | null; blocks: Block[] }

export const EXPLORE_TOOLS = new Set(['read_file', 'list_dir', 'search']);

/** Split items into turns (a user message and what followed it), grouping explore runs. */
export function groupTurns(items: Item[]): Turn[] {
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  for (const it of items) {
    if (it.kind === 'user') {
      cur = { key: it.key, user: it, blocks: [] };
      turns.push(cur);
      continue;
    }
    if (!cur) { cur = { key: 'start', user: null, blocks: [] }; turns.push(cur); }
    const last = cur.blocks[cur.blocks.length - 1];
    if (it.kind === 'tool' && EXPLORE_TOOLS.has(it.name)) {
      if (last?.kind === 'explore') last.tools.push(it);
      else cur.blocks.push({ kind: 'explore', key: `x${it.key}`, tools: [it] });
      continue;
    }
    if (it.kind === 'tool' && it.name === 'run_command') {
      if (last?.kind === 'commands') last.tools.push(it);
      else cur.blocks.push({ kind: 'commands', key: `c${it.key}`, tools: [it] });
      continue;
    }
    // Thinking between two explore calls doesn't split the group: it shows inside the turn instead.
    cur.blocks.push({ kind: 'item', key: it.key, item: it });
  }
  return turns;
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "Explored 3 files and 1 search" (or "Exploring…" while the last one runs). */
export function exploreLabel(tools: ToolItem[]): string {
  const running = tools.some((t) => t.endAt === null);
  const files = new Set(tools.filter((t) => t.name === 'read_file').map((t) => String(t.input.path ?? ''))).size;
  const folders = tools.filter((t) => t.name === 'list_dir').length;
  const searches = tools.filter((t) => t.name === 'search').length;
  const parts = [
    files && plural(files, 'file'),
    folders && plural(folders, 'folder'),
    searches && plural(searches, 'search', 'searches'),
  ].filter(Boolean) as string[];
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? 'the project';
  return `${running ? 'Exploring' : 'Explored'} ${list}`;
}

/** "Ran a command", "Ran 3 commands" (or "Running…" while the last one runs). Checks after edits count too. */
export function commandsLabel(tools: ToolItem[]): string {
  const running = tools.some((t) => t.endAt === null);
  const n = tools.length;
  const what = n === 1 ? 'a command' : `${n} commands`;
  return running ? `Running ${what}…` : `Ran ${what}`;
}
