import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChangelogDialog } from './Changelog';
import { CHANGELOG } from '../changelog';

afterEach(cleanup);

describe('ChangelogDialog', () => {
  it('shows what each release added and updated, and closes with Esc', async () => {
    const onClose = vi.fn();
    render(<ChangelogDialog onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: /what.s new/i })).toBeTruthy();
    expect(screen.getByText(`v${CHANGELOG[0].version}`)).toBeTruthy();
    expect(screen.getAllByText('Added').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Updated').length).toBeGreaterThan(0);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
