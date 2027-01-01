import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api, type SessionInfo } from '../api';
import { ChooseModel } from './ChooseModel';
import { ConsentCard } from './Consent';
import { reportUrl } from './Report';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const session = { id: 's1', provider: { id: 'nvidia', name: 'NVIDIA NIM', available: false } } as SessionInfo;
const nothing = () => {};
const choose = (over = {}) => render(<ChooseModel session={session} onChosen={nothing} onOpenRouter={nothing} onKey={nothing} onLater={nothing} {...over} />);

describe('choose a model', () => {
  let opened: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { opened = vi.spyOn(window, 'open').mockReturnValue(null); });

  it('lists local models that can use tools and opens the one picked', async () => {
    vi.spyOn(api, 'localModels').mockResolvedValue({ apps: [{ id: 'ollama', name: 'Ollama', running: true, models: [{ id: 'coder', spec: 'ollama:coder', tools: true, context: null }, { id: 'chatty', spec: 'ollama:chatty', tools: false, context: null }] }] });
    const set = vi.spyOn(api, 'setModel').mockResolvedValue(session);
    const onChosen = vi.fn();
    choose({ onChosen });
    fireEvent.click(await screen.findByRole('button', { name: /coder/ }));
    await waitFor(() => expect(onChosen).toHaveBeenCalled());
    expect(set).toHaveBeenCalledWith('s1', 'ollama:coder');
    expect(screen.queryByText('chatty')).toBeNull();
  });

  it('says where to get one when none runs, and can look again', async () => {
    const look = vi.spyOn(api, 'localModels').mockResolvedValue({ apps: [{ id: 'ollama', name: 'Ollama', running: false, models: [] }] });
    choose();
    fireEvent.click(await screen.findByRole('button', { name: /Get Ollama/ }));
    expect(opened.mock.calls[0][0]).toBe('https://ollama.com/download');
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }));
    await waitFor(() => expect(look).toHaveBeenCalledTimes(2));
  });

  it('signs in with OpenRouter in the browser', async () => {
    vi.spyOn(api, 'localModels').mockResolvedValue({ apps: [] });
    vi.spyOn(api, 'signIn').mockResolvedValue({ url: 'https://openrouter.ai/auth?x=1' });
    vi.spyOn(api, 'signInState').mockResolvedValueOnce({ state: 'waiting', error: null }).mockResolvedValue({ state: 'done', error: null });
    const onOpenRouter = vi.fn();
    choose({ onOpenRouter });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(onOpenRouter).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(opened.mock.calls[0][0]).toContain('openrouter.ai/auth');
  });
});

describe('consent and reports', () => {
  it('sends nothing until the button is pressed', async () => {
    const set = vi.spyOn(api, 'setConsent').mockResolvedValue({ online: true });
    const onAgreed = vi.fn();
    render(<ConsentCard provider="Groq" onAgreed={onAgreed} onModel={nothing} />);
    expect(set).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Agree and continue' }));
    await waitFor(() => expect(onAgreed).toHaveBeenCalled());
    expect(set).toHaveBeenCalledWith(true);
  });

  it('puts the reply in a report only when asked, and cuts a long one', () => {
    const base = { reason: 'Something else', details: '', model: 'a:b', version: '1.0.0' };
    expect(reportUrl({ ...base, reply: null })).not.toContain('The+reply');
    const url = reportUrl({ ...base, reply: 'x'.repeat(9000) });
    expect(new URL(url).searchParams.get('body')).toContain('The reply');
    expect(url.length).toBeLessThan(4000);
  });
});
