import { describe, expect, it, vi } from 'vitest';
import { readEvents, subscribe, takeTokenFromUrl, hasToken, setToken, startFolder, api, TOKEN_HEADER, type AgentEvent } from './api';

const stream = (chunks: string[]) => new ReadableStream<Uint8Array>({
  start(c) { for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch)); c.close(); },
});

describe('api', () => {
  it('parses Server-Sent Events split across chunks, skipping comments', async () => {
    const got: AgentEvent[] = [];
    await readEvents(stream([': connected\n\n', 'id: 1\ndata: {"seq":1,"type":"te', 'xt_delta","text":"a"}\n\nid: 2\r\ndata: {"seq":2,"type":"reply_end"}\r\n\r\n']), (e) => got.push(e));
    expect(got).toEqual([{ seq: 1, type: 'text_delta', text: 'a' }, { seq: 2, type: 'reply_end' }]);
  });

  it('takes the token from the URL fragment once and clears it from the address bar', () => {
    setToken(null);
    const replaceState = vi.fn();
    const loc = { hash: '#token=abc123', pathname: '/', search: '' } as Location;
    expect(takeTokenFromUrl(loc, { replaceState } as unknown as History)).toBe(true);
    expect(hasToken()).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
  });

  it('takes the folder a second h-chat web asked for', () => {
    setToken(null);
    const loc = { hash: '#token=abc&cwd=%2Fhome%2Fme%2Fapp', pathname: '/', search: '' } as Location;
    takeTokenFromUrl(loc, { replaceState: vi.fn() } as unknown as History);
    expect(startFolder()).toBe('/home/me/app');
  });

  it('sends the token as a header, never in the URL', async () => {
    setToken('secret-token');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, cwd: '/p' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await api.health();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/health');
    expect(url).not.toContain('secret-token');
    expect((init.headers as Record<string, string>)[TOKEN_HEADER]).toBe('secret-token');
    vi.unstubAllGlobals();
  });

  it('turns server errors into ApiError with the server message', async () => {
    setToken('t');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'A reply is still running.' }), { status: 409 })));
    await expect(api.prompt('s', 'x')).rejects.toMatchObject({ status: 409, message: 'A reply is still running.' });
    vi.unstubAllGlobals();
  });

  it('says it is reconnecting as soon as the event stream drops, before the next try', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(stream(['id: 1\ndata: {"seq":1,"type":"reply_end"}\n\n'])));
    vi.stubGlobal('fetch', fetchMock);
    const seen: string[] = [];
    const stop = subscribe('s', () => {}, (s) => seen.push(s));
    await vi.advanceTimersByTimeAsync(400); // the next try starts after 500 ms
    expect(seen).toEqual(['connecting', 'open', 'reconnecting']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
