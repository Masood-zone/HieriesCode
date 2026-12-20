import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api, ApiError } from '../api';
import { filterSessions, groupByDay, Rail, shortAgo, Sidebar } from './Sidebar';
import { modelLabel } from './ModelPicker';
import { FirstRun } from './FirstRun';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('sidebar', () => {
  it('groups sessions by day and shows short ages', () => {
    const now = new Date('2026-12-17T15:00:00');
    const at = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
    const g = groupByDay([{ updated: at(2) }, { updated: at(20) }, { updated: at(100) }], now);
    expect(g.map((x) => [x.label, x.items.length])).toEqual([['Today', 1], ['Yesterday', 1], ['Earlier', 1]]);
    expect(shortAgo(at(2), now.getTime())).toBe('2h');
    expect(shortAgo(at(100), now.getTime())).toBe('4d');
  });
  it('names models readably', () => {
    expect(modelLabel('moonshotai/kimi-k3.1-pro')).toBe('Kimi K3.1 Pro');
    expect(modelLabel('qwen/qwen4-35b-a3b')).toBe('Qwen4 35B A3B');
  });
});

describe('first run', () => {
  it('a refused key says so and is cleared; a good key connects', async () => {
    vi.spyOn(api, 'providers').mockResolvedValue({ providers: [
      { id: 'nvidia', name: 'NVIDIA NIM', local: false, needsKey: true, site: 'https://build.nvidia.com', hasKey: false, maskedKey: null, saved: false, fromEnvironment: false, search: false },
      { id: 'groq', name: 'Groq', local: false, needsKey: true, site: 'https://console.groq.com/keys', hasKey: false, maskedKey: null, saved: false, fromEnvironment: false, search: false },
    ] });
    const put = vi.spyOn(api, 'putKey')
      .mockRejectedValueOnce(new ApiError(400, 'NVIDIA NIM refused that key (401). Check it and try again.'))
      .mockResolvedValueOnce({ id: 'nvidia', name: 'NVIDIA NIM', hasKey: true, maskedKey: 'nvapi-…7f3a', saved: true });
    const onConnected = vi.fn();
    const user = userEvent.setup();
    render(<FirstRun preferred="nvidia" onConnected={onConnected} />);
    expect(screen.getByText('Welcome to HieriesCode')).toBeTruthy();
    const input = screen.getByLabelText('NVIDIA NIM API key') as HTMLInputElement;
    expect(input.type).toBe('password');
    await user.type(input, 'nvapi-wrong{Enter}');
    expect(await screen.findByText('NVIDIA refused this key. Check that you copied all of it.')).toBeTruthy();
    expect(input.value).toBe('');
    await user.type(input, 'nvapi-good{Enter}');
    expect(put).toHaveBeenLastCalledWith('nvidia', 'nvapi-good');
    expect(onConnected).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Use a different provider/ }));
    await user.click(screen.getByRole('button', { name: 'Groq' }));
    expect(screen.getByRole('button', { name: 'Connect Groq' })).toBeTruthy();
  });
});

describe('sidebar search, rename and delete', () => {
  const now = new Date().toISOString();
  const saved = [
    { id: 'a1', title: 'Limit the login route', updated: now, model: 'x:m', messageCount: 4 },
    { id: 'b2', title: 'Explain this codebase', updated: now, model: 'x:m', messageCount: 2 },
  ];
  const props = { cwd: '/p', folderName: 'p', currentId: 'a1', refreshKey: 0, settingsOpen: false, onNew: () => {}, onOpen: () => {}, onProject: () => {}, onSettings: () => {} };

  it('filters titles by every word, in any order', () => {
    expect(filterSessions(saved, 'route LOGIN').map((s) => s.id)).toEqual(['a1']);
    expect(filterSessions(saved, '  ').length).toBe(2);
    expect(filterSessions(saved, 'nothing').length).toBe(0);
  });

  it('searches, renames and deletes from the row menu', async () => {
    vi.spyOn(api, 'listSessions').mockResolvedValue({ cwd: '/p', open: [], saved });
    const rename = vi.spyOn(api, 'renameSession').mockResolvedValue({ ok: true, title: 'Rate limits' });
    const del = vi.spyOn(api, 'deleteSession').mockResolvedValue({ ok: true });
    const onDeleted = vi.fn();
    const user = userEvent.setup();
    render(<Sidebar {...props} onDeleted={onDeleted} />);
    await screen.findByText('Limit the login route');

    await user.type(screen.getByLabelText('Search sessions'), 'codebase');
    expect(screen.queryByText('Limit the login route')).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByText('Limit the login route')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'More for “Limit the login route”' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const box = screen.getByLabelText('New name for “Limit the login route”');
    await user.clear(box);
    await user.type(box, 'Rate limits{Enter}');
    expect(rename).toHaveBeenCalledWith('a1', 'Rate limits', '/p');
    expect(await screen.findByText('Rate limits')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'More for “Explain this codebase”' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete session' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(del).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'More for “Explain this codebase”' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(del).toHaveBeenCalledWith('b2', '/p');
    await waitFor(() => expect(screen.queryByText('Explain this codebase')).toBeNull());
    expect(onDeleted).toHaveBeenCalledWith('b2');
  });

  it('Ctrl+K focuses the search box', async () => {
    vi.spyOn(api, 'listSessions').mockResolvedValue({ cwd: '/p', open: [], saved });
    const { rerender } = render(<Sidebar {...props} />);
    await screen.findByText('Explain this codebase');
    rerender(<Sidebar {...props} searchKey={1} />);
    expect(document.activeElement).toBe(screen.getByLabelText('Search sessions'));
  });
});

describe('collapsing the sidebar', () => {
  const props = { cwd: '/p', folderName: 'p', currentId: null, refreshKey: 0, settingsOpen: false, onNew: () => {}, onOpen: () => {}, onProject: () => {}, onSettings: () => {} };
  it('shows a Hide button only when it can collapse, and the rail can bring it back', async () => {
    vi.spyOn(api, 'listSessions').mockResolvedValue({ cwd: '/p', open: [], saved: [] });
    const collapse = vi.fn();
    const { rerender } = render(<Sidebar {...props} />);
    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull();
    rerender(<Sidebar {...props} onCollapse={collapse} />);
    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    expect(collapse).toHaveBeenCalled();
    cleanup();
    const expand = vi.fn();
    render(<Rail onNew={() => {}} onSessions={() => {}} onSettings={() => {}} settingsOpen={false} onExpand={expand} />);
    await userEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    expect(expand).toHaveBeenCalled();
  });
});

describe('sidebar width', () => {
  const props = { cwd: '/p', folderName: 'p', currentId: null, refreshKey: 0, settingsOpen: false, onNew: () => {}, onOpen: () => {}, onProject: () => {}, onSettings: () => {}, onCollapse: () => {} };
  it('resizes with the keyboard, stays within its limits, remembers the width and resets', async () => {
    vi.spyOn(api, 'listSessions').mockResolvedValue({ cwd: '/p', open: [], saved: [] });
    localStorage.clear();
    render(<Sidebar {...props} />);
    const handle = screen.getByRole('separator', { name: 'Sidebar width' });
    expect(handle.getAttribute('aria-valuenow')).toBe('264');
    handle.focus();
    await userEvent.keyboard('{ArrowRight}{Shift>}{ArrowRight}{/Shift}');
    expect(handle.getAttribute('aria-valuenow')).toBe('314');
    expect(localStorage.getItem('hieries.sidebar.width')).toBe('314');
    await userEvent.keyboard('{End}');
    expect(handle.getAttribute('aria-valuenow')).toBe('480');
    await userEvent.keyboard('{Home}');
    expect(handle.getAttribute('aria-valuenow')).toBe('200');
    cleanup();
    render(<Sidebar {...props} />);
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('200'); // remembered
    await userEvent.dblClick(screen.getByRole('separator'));
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('264');
  });
  it('has no handle where it cannot be resized (the overlay)', () => {
    vi.spyOn(api, 'listSessions').mockResolvedValue({ cwd: '/p', open: [], saved: [] });
    render(<Sidebar {...props} overlay />);
    expect(screen.queryByRole('separator')).toBeNull();
  });
});
