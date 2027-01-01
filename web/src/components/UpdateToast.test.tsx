import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api, type UpdateInfo, type UpdateResult } from '../api';
import { UpdateToast } from './States';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// The toast compares the server's version with the build's own; "the same version" must stay true after each release.
declare const __APP_VERSION__: string;
const info = (o: Partial<UpdateInfo> = {}): UpdateInfo => ({ available: true, version: '2.8.0', running: __APP_VERSION__, restartPending: false, restartable: true, ...o });
const result = (o: Partial<UpdateResult> = {}): UpdateResult => ({ ok: true, from: '2.7.4', to: '2.8.0', changed: true, warnings: [], restartPending: false, restartable: true, turnsRunning: false, ...o });

describe('UpdateToast', () => {
  it('shows nothing when up to date', async () => {
    const spy = vi.spyOn(api, 'update').mockResolvedValue(info({ available: false }));
    render(<UpdateToast />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('updates, waits for the restart and offers a reload', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'update').mockImplementation(async (check = true) => (check ? info() : info({ running: '2.8.0' })));
    vi.spyOn(api, 'runUpdate').mockResolvedValue(result());
    render(<UpdateToast />);
    await user.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/Updated to v2\.8\.0\. Restarting/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Reload' }, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText('Updated to v2.8.0')).toBeTruthy();
  });

  it('says to restart by hand when the server cannot restart itself', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'update').mockResolvedValue(info());
    vi.spyOn(api, 'runUpdate').mockResolvedValue(result({ restartable: false }));
    render(<UpdateToast />);
    await user.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/Stop/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  });

  it('shows a clear failure with the fallback command', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'update').mockResolvedValue(info());
    vi.spyOn(api, 'runUpdate').mockResolvedValue(result({ ok: false, error: 'You have uncommitted changes in the install folder.', code: 'dirty', hint: 'git stash && h-chat update' }));
    render(<UpdateToast />);
    await user.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/uncommitted changes/)).toBeTruthy();
    expect(screen.getByText('git stash && h-chat update')).toBeTruthy();
  });

  it('shows a network failure from the request itself', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'update').mockResolvedValue(info());
    vi.spyOn(api, 'runUpdate').mockRejectedValue(new Error('Lost the connection to h-chat web. Is it still running?'));
    render(<UpdateToast />);
    await user.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(await screen.findByText(/Lost the connection/)).toBeTruthy();
    expect(screen.getByText('h-chat update')).toBeTruthy();
  });
});
