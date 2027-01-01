import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api, type Mode, type PermissionRequest } from '../api';
import { PermissionCard, permissionReason, permissionTitle } from './Approval';
import { PlanCard } from './PlanCard';
import { ModePill } from './ModePill';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const options = [{ id: 'yes', label: 'Yes' }, { id: 'always', label: 'always' }, { id: 'no', label: 'No', feedback: true }];
const cmd = (command: string, reason: string | null = 'deletes files'): PermissionRequest => ({
  type: 'permission_request', id: 'perm_1', tool: 'run_command', kind: 'commands', title: 'Run command',
  preview: { kind: 'command', command, note: 'Auto mode asks…', reason }, question: 'Do you want to run this command?', subject: null, options,
});

describe('permission card', () => {
  it('says what it asks and why, in HieriesCode words', () => {
    const r = cmd('rm -rf dist && npm run build');
    expect(permissionTitle(r)).toBe('Allow HieriesCode to run this command?');
    expect(permissionReason(r, 'auto')).toBe('This deletes files, so Auto mode asks first.');
    const edit: PermissionRequest = { ...r, tool: 'edit_file', kind: 'file edits', subject: 'auth.ts', preview: { kind: 'edit', path: 'src/auth.ts', hunks: [] } };
    expect(permissionTitle(edit)).toBe('Allow HieriesCode to edit auth.ts?');
    expect(permissionReason(edit, 'manual')).toBe('Manual mode asks before every action.');
  });

  it('answers with 1, 2 and 3 (3 asks what to do instead)', async () => {
    const answer = vi.spyOn(api, 'answer').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<PermissionCard sessionId="s" request={cmd('rm -rf dist')} mode="auto" />);
    expect(screen.getByText('rm -rf dist')).toBeTruthy();
    expect(document.activeElement?.textContent).toContain('Allow once'); // focused, so keys work at once
    await user.keyboard('2');
    expect(answer).toHaveBeenLastCalledWith('s', 'perm_1', 'always', '');
    cleanup();

    render(<PermissionCard sessionId="s" request={{ ...cmd('rm -rf dist'), id: 'perm_2' }} mode="auto" />);
    await user.keyboard('3');
    const box = screen.getByLabelText('What should HieriesCode do instead?');
    expect(document.activeElement).toBe(box);
    await user.keyboard('1'); // typing a digit in the box is text, not an answer
    expect((box as HTMLInputElement).value).toBe('1');
    await user.clear(box);
    await user.type(box, 'only delete dist/tmp{Enter}');
    expect(answer).toHaveBeenLastCalledWith('s', 'perm_2', 'no', 'only delete dist/tmp');
  });

  it('ignores number keys while the user types elsewhere', async () => {
    const answer = vi.spyOn(api, 'answer').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<><textarea aria-label="other" /><PermissionCard sessionId="s" request={cmd('ls')} mode="auto" /></>);
    await user.click(screen.getByLabelText('other'));
    await user.keyboard('1');
    expect(answer).not.toHaveBeenCalled();
  });
});

describe('plan card', () => {
  const item = { kind: 'plan' as const, key: 'p', id: 'plan_1', markdown: '# Add rate limiting\n\n1. Add a limiter', file: '/home/u/.hierieschat/plans/x.md', choice: null };

  it('renders the plan and approves with 1 / 2', async () => {
    const answer = vi.spyOn(api, 'answer').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<PlanCard item={item} sessionId="s" waiting />);
    expect(screen.getByText('Add rate limiting')).toBeTruthy();
    expect(screen.getByText('Read-only draft')).toBeTruthy();
    await user.keyboard('2');
    expect(answer).toHaveBeenCalledWith('s', 'plan_1', 'manual', '');
  });

  it('keep planning sends the change to make', async () => {
    const answer = vi.spyOn(api, 'answer').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<PlanCard item={item} sessionId="s" waiting />);
    await user.click(screen.getByRole('button', { name: /Keep planning/ }));
    await user.type(screen.getByLabelText('What should change in the plan?'), 'use Redis{Enter}');
    expect(answer).toHaveBeenCalledWith('s', 'plan_1', 'keep', 'use Redis');
  });

  it('shows the outcome once answered, with no buttons', () => {
    render(<PlanCard item={{ ...item, choice: 'auto' }} sessionId="s" waiting={false} />);
    expect(screen.getByText(/Approved · edits run without asking/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
  });
});

describe('mode pill', () => {
  it('switches mode from the slider; UltraCode needs a confirmation', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    // Use a stateful wrapper so the pill re-renders with the new mode
    function Wrapper() {
      const [mode, setMode] = React.useState<Mode>('auto');
      return <ModePill mode={mode} onChange={(m) => { onChange(m); setMode(m); }} />;
    }
    render(<Wrapper />);
    await user.click(screen.getByRole('button', { name: /Auto/ }));
    // Click the Plan stop in the slider (radio with aria-label "Plan")
    await user.click(screen.getByRole('radio', { name: /Plan/ }));
    expect(onChange).toHaveBeenLastCalledWith('plan');

    // Now the pill shows "Plan", open it again
    await user.click(screen.getByRole('button', { name: /Plan/ }));
    await user.click(screen.getByRole('radio', { name: /UltraCode/ }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog', { name: 'Turn on UltraCode?' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull()); // it fades out first
    expect(onChange).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Plan/ }));
    await user.click(screen.getByRole('radio', { name: /UltraCode/ }));
    await user.click(screen.getByRole('button', { name: 'Turn on UltraCode' }));
    expect(onChange).toHaveBeenLastCalledWith('ultracode');
  });
});
