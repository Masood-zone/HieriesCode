import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Conversation } from './Conversation';
import type { Item } from '../transcript';

afterEach(cleanup);

const tool = (id: string, name: string, input: Record<string, unknown>, extra: Partial<Extract<Item, { kind: 'tool' }>> = {}): Item => ({
  kind: 'tool', key: `t${id}`, id, name, input, summary: 'ok', isError: false, content: null, display: null, startAt: 0, endAt: 1, ...extra,
});

describe('conversation rendering', () => {
  it('shows an explore group, an edit with its diff, a command and a markdown answer', async () => {
    const items: Item[] = [
      { kind: 'user', key: 'u', text: 'Add rate limiting', notes: [], at: 0 },
      tool('1', 'read_file', { path: 'a.ts' }), tool('2', 'search', { pattern: 'login' }),
      tool('3', 'edit_file', { path: 'src/auth.ts' }, { display: { kind: 'edit', path: 'src/auth.ts', added: 1, removed: 1, hunks: [{ startLine: 20, old: 'old line', new: 'new line' }] } }),
      tool('4', 'run_command', { command: 'npm test' }, { display: { kind: 'command', command: 'npm test', exitCode: 0 }, content: 'exit code: 0\n14 passed' }),
      { kind: 'assistant', key: 'a', text: 'Added `loginLimiter`.\n\n<script>alert(1)</script>', streaming: false },
      { kind: 'footer', key: 'f', stats: { ms: 41_000, inTokens: 18_400, outTokens: 2100, requests: 7 } },
    ];
    const { container } = render(<Conversation items={items} running={false} empty={null} />);
    expect(screen.getByText('Explored 1 file and 1 search')).toBeTruthy();
    expect(screen.getByText('Edited')).toBeTruthy();
    expect(screen.getByText('old line')).toBeTruthy(); // edits open by default
    expect(screen.getByText('new line')).toBeTruthy();
    // Terminal commands are folded away: only "Ran a command" shows until it is opened.
    expect(screen.getByText('Ran a command')).toBeTruthy();
    expect(screen.queryByText('npm test')).toBeNull();
    expect(screen.getByText('loginLimiter').tagName).toBe('CODE');
    expect(container.querySelector('script')).toBeNull(); // raw HTML is not rendered
    expect(screen.getByText('41s · 18k in · 2.1k out · 7 requests')).toBeTruthy();
    await userEvent.click(screen.getByText('Explored 1 file and 1 search'));
    expect(screen.getByText('a.ts')).toBeTruthy();
    await userEvent.click(screen.getByText('Ran a command'));
    expect(screen.getByText('npm test')).toBeTruthy();
    expect(screen.getByText('Ran')).toBeTruthy();
  });

  it('shows the tasks card at the top of the running turn and hides todo_write rows', () => {
    const todos = [{ content: 'Read the auth routes', status: 'completed' as const }, { content: 'Write the test', status: 'pending' as const }];
    const items: Item[] = [
      { kind: 'user', key: 'u', text: 'go', notes: [], at: 0 },
      tool('d', 'todo_write', { todos }, { display: { kind: 'todos', todos } }),
    ];
    render(<Conversation items={items} running empty={null} />);
    expect(screen.getByRole('region', { name: 'Tasks' })).toBeTruthy();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(screen.queryByText('todo_write')).toBeNull();
  });
});

describe('waiting and denied rows', () => {
  it('a tool waiting on its permission card says so; a denied command says it did not run', () => {
    const items: Item[] = [
      { kind: 'user', key: 'u', text: 'clean', notes: [], at: 0 },
      tool('1', 'run_command', { command: 'rm -rf dist' }, { summary: 'Denied by user', isError: true }),
      tool('2', 'run_command', { command: 'rm -f dist/old.js' }, { summary: null, endAt: null }),
    ];
    render(<Conversation items={items} running empty={null} pendingIds={['perm_abc']} />);
    expect(screen.getByText("Didn't run")).toBeTruthy();
    expect(screen.getByText('Waiting for your approval to run a command…')).toBeTruthy();
  });
});
