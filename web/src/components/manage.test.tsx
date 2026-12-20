// Settings → Commands, MCP servers and Hooks: each lists what is loaded, and can create, edit and delete.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api } from '../api';
import { CommandsTab, HooksTab, McpTab } from './ManageTabs';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(() => { vi.spyOn(api, 'customCommands').mockResolvedValue({ commands: [] }); });

describe('Commands', () => {
  it('lists commands, hides Edit/Delete for read-only ones, and creates a new one', async () => {
    vi.spyOn(api, 'customCommands').mockResolvedValue({ commands: [
      { name: 'ship', description: 'Ship it', scope: 'user', editable: true, file: '/h/ship.md' },
      { name: 'old', description: 'From Claude', scope: '.claude (user)', editable: false, file: '/c/old.md' },
    ] });
    const create = vi.spyOn(api, 'createCommand').mockResolvedValue({ command: { name: 'review' } });
    render(<CommandsTab sessionId={null} />);
    expect(await screen.findByText('/ship')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Delete/ })).toHaveLength(1); // only the editable one
    await userEvent.click(screen.getByRole('button', { name: /New command/ }));
    await userEvent.type(screen.getByLabelText('Name'), 'review');
    await userEvent.type(screen.getByLabelText('Prompt'), 'Review $ARGUMENTS');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'review', description: '', body: 'Review $ARGUMENTS', scope: 'user' }, undefined));
  });

  it('asks before deleting', async () => {
    vi.spyOn(api, 'customCommands').mockResolvedValue({ commands: [{ name: 'ship', description: '', scope: 'project', editable: true, file: 'f' }] });
    const del = vi.spyOn(api, 'deleteCommand').mockResolvedValue({ ok: true });
    render(<CommandsTab sessionId="s1" />);
    await userEvent.click(await screen.findByRole('button', { name: /Delete/ }));
    expect(del).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Delete/ }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('ship', 's1'));
  });
});

describe('MCP servers', () => {
  const files = { user: '~/.hierieschat/mcp.json', project: '.mcp.json' };
  it('shows status and masked env names, and adds a server with parsed arguments and env', async () => {
    vi.spyOn(api, 'mcpServers').mockResolvedValue({ files, servers: [
      { name: 'files', scope: 'user', file: 'f', command: 'npx', args: ['-y', 'srv'], env: { TOKEN: '••••1234' }, cwd: null, overridden: false, status: { state: 'ready', error: null, tools: 3 } },
    ] });
    const create = vi.spyOn(api, 'createMcp').mockResolvedValue({ server: { name: 'db' } });
    render(<McpTab sessionId={null} />);
    expect(await screen.findByText('3 tools')).toBeTruthy();
    expect(screen.getByText(/env: TOKEN/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Add server/ }));
    await userEvent.type(screen.getByLabelText('Name'), 'db');
    await userEvent.type(screen.getByLabelText('Command'), 'node');
    await userEvent.type(screen.getByLabelText('Arguments'), 'server.js "my dir"');
    await userEvent.type(screen.getByLabelText('Environment variables'), 'URL=http://x?a=b');
    await userEvent.click(screen.getByRole('radio', { name: /This project only/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: 'db', scope: 'project', command: 'node', args: ['server.js', 'my dir'], env: { URL: 'http://x?a=b' } }, undefined));
  });

  it('rejects a malformed env line before sending', async () => {
    vi.spyOn(api, 'mcpServers').mockResolvedValue({ files, servers: [] });
    const create = vi.spyOn(api, 'createMcp');
    render(<McpTab sessionId={null} />);
    await userEvent.click(await screen.findByRole('button', { name: /Add server/ }));
    await userEvent.type(screen.getByLabelText('Name'), 'db');
    await userEvent.type(screen.getByLabelText('Command'), 'node');
    await userEvent.type(screen.getByLabelText('Environment variables'), 'oops');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/NAME=value/);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('Hooks', () => {
  const base = { events: ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop'], files: { user: 'u', project: 'p' } };
  it('lists hooks, locks Claude-style ones, and creates one', async () => {
    vi.spyOn(api, 'hooks').mockResolvedValue({ ...base, hooks: [
      { id: 'user:Stop:0', event: 'Stop', matcher: '', command: 'echo done', timeout: null, scope: 'user', file: 'u', known: true, editable: true, deletable: true },
      { id: '.claude (user):PreToolUse:0', event: 'PreToolUse', matcher: 'Bash', command: 'check.sh', timeout: 5, scope: '.claude (user)', file: 'c', known: true, editable: false, deletable: false },
    ] });
    const create = vi.spyOn(api, 'createHook').mockResolvedValue({ hook: { id: 'x' } });
    render(<HooksTab sessionId={null} />);
    expect(await screen.findByText('echo done')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Edit/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /New hook/ }));
    await userEvent.type(screen.getByLabelText('Command'), 'npx prettier --write .');
    await userEvent.type(screen.getByLabelText(/Only for tools/), 'write_file');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ event: 'PostToolUse', matcher: 'write_file', command: 'npx prettier --write .', timeout: null, scope: 'user' }, undefined));
  });
});
