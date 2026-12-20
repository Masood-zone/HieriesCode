import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api, type Question } from '../api';
import { QuestionCard } from './QuestionCard';
import { initialState, reduce } from '../transcript';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const db: Question = { header: 'Database', question: 'Which database?', multiSelect: false, options: [{ label: 'Postgres', description: 'Relational' }, { label: 'Redis' }] };
const feats: Question = { header: 'Features', question: 'Which features?', multiSelect: true, options: [{ label: 'Auth' }, { label: 'Billing' }, { label: 'Search' }] };
const item = (questions: Question[], choice: string | null = null) => ({ kind: 'question' as const, key: 'q', id: 'q_1', questions, choice });
const mount = (questions: Question[]) => render(<QuestionCard item={item(questions)} sessionId="s" waiting />);

describe('question card', () => {
  it('single choice: radio options with descriptions, 1-9 pick, submit sends the label', async () => {
    const send = vi.spyOn(api, 'answerQuestion').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    mount([db]);
    expect(screen.getByRole('radiogroup', { name: 'Which database?' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Postgres' }).getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Relational')).toBeTruthy();
    const submit = screen.getByRole('button', { name: 'Submit answers' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.keyboard('2');
    expect(screen.getByRole('radio', { name: 'Redis' }).getAttribute('aria-checked')).toBe('true');
    await user.keyboard('1');
    expect(screen.getByRole('radio', { name: 'Redis' }).getAttribute('aria-checked')).toBe('false');
    await user.click(submit);
    expect(send).toHaveBeenCalledWith('s', 'q_1', { answers: [{ selected: ['Postgres'], other: null }] });
    expect(await screen.findByText('Questions answered')).toBeTruthy();
  });

  it('multi choice: checkboxes toggle with Space, arrows move focus, Enter on the last submits', async () => {
    const send = vi.spyOn(api, 'answerQuestion').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    mount([feats]);
    await new Promise((r) => setTimeout(r, 5));
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Auth' }));
    await user.keyboard(' ');
    await user.keyboard('{ArrowDown}{ArrowDown} ');
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Search' }));
    await user.keyboard('{Enter}');
    expect(send).toHaveBeenCalledWith('s', 'q_1', { answers: [{ selected: ['Auth', 'Search'], other: null }] });
  });

  it('Other: typing selects it, replaces a single choice, and is sent as text', async () => {
    const send = vi.spyOn(api, 'answerQuestion').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    mount([db]);
    await user.keyboard('1');
    await user.type(screen.getByLabelText('Other answer'), 'SQLite');
    expect(screen.getByRole('radio', { name: 'Postgres' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('radio', { name: 'Other' }).getAttribute('aria-checked')).toBe('true');
    await user.keyboard('{Enter}');
    expect(send).toHaveBeenCalledWith('s', 'q_1', { answers: [{ selected: [], other: 'SQLite' }] });
  });

  it('Other chosen with no text is not an answer; number key goes to the text box', async () => {
    const user = userEvent.setup();
    mount([db]);
    await user.keyboard('3');
    expect(document.activeElement).toBe(screen.getByLabelText('Other answer'));
    expect((screen.getByRole('button', { name: 'Submit answers' }) as HTMLButtonElement).disabled).toBe(true);
    await user.keyboard('x');
    expect((screen.getByRole('button', { name: 'Submit answers' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('several questions: tabs, validation until all answered, review step', async () => {
    const send = vi.spyOn(api, 'answerQuestion').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    mount([db, feats]);
    const submit = () => screen.getByRole('button', { name: 'Submit answers' }) as HTMLButtonElement;
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Database', 'Features', 'Review']);
    await user.keyboard('1');
    expect(submit().disabled).toBe(true); // second question still open
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('group', { name: 'Which features?' })).toBeTruthy();
    await user.keyboard('2');
    expect(submit().disabled).toBe(false);
    await user.click(screen.getByRole('tab', { name: 'Review' }));
    expect(screen.getByText('Review your answers')).toBeTruthy();
    expect(screen.getByText('Postgres')).toBeTruthy();
    expect(screen.getByText('Billing')).toBeTruthy();
    await user.click(submit());
    expect(send).toHaveBeenCalledWith('s', 'q_1', { answers: [{ selected: ['Postgres'], other: null }, { selected: ['Billing'], other: null }] });
  });

  it('Esc dismisses with cancelled; Esc inside Other only leaves the text box', async () => {
    const send = vi.spyOn(api, 'answerQuestion').mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    mount([db]);
    await user.click(screen.getByLabelText('Other answer'));
    await user.keyboard('{Escape}');
    expect(send).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Other' }));
    await user.keyboard('{Escape}');
    expect(send).toHaveBeenCalledWith('s', 'q_1', { cancelled: true });
    expect(await screen.findByText('Questions skipped')).toBeTruthy();
  });

  it('shows an error and stays open when sending fails', async () => {
    vi.spyOn(api, 'answerQuestion').mockRejectedValue(new Error('nope'));
    const user = userEvent.setup();
    mount([db]);
    await user.keyboard('1');
    await user.click(screen.getByRole('button', { name: 'Submit answers' }));
    expect((await screen.findByRole('alert')).textContent).toContain('nope');
    expect(screen.getByRole('radio', { name: 'Postgres' })).toBeTruthy();
  });

  it('a11y: every control has a name, the tab panel is labelled, no buttons once closed', () => {
    mount([db, feats]);
    for (const b of screen.getAllByRole('button')) expect((b.textContent || b.getAttribute('aria-label'))?.trim()).toBeTruthy();
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getByRole('tablist').getAttribute('aria-label')).toBe('Questions');
    cleanup();
    render(<QuestionCard item={item([db], 'cancelled')} sessionId="s" waiting={false} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText('Questions skipped')).toBeTruthy();
  });
});

describe('question transcript', () => {
  it('adds a question item, closes it, and cancels it when the turn ends', () => {
    const ev = { seq: 1, at: 1, type: 'question_request' as const, id: 'q_1', questions: [db] };
    let s = reduce(initialState, ev as never);
    expect(s.pending).toHaveLength(1);
    expect(s.items.at(-1)).toMatchObject({ kind: 'question', id: 'q_1', choice: null });
    const closed = reduce(s, { seq: 2, at: 2, type: 'request_closed', id: 'q_1', choice: 'answered' } as never);
    expect(closed.pending).toHaveLength(0);
    expect(closed.items.find((i) => i.kind === 'question')).toMatchObject({ choice: 'answered' });
    s = reduce(s, { seq: 3, at: 3, type: 'turn_end', stats: {} } as never);
    expect(s.items.find((i) => i.kind === 'question')).toMatchObject({ choice: 'cancelled' });
  });
});
