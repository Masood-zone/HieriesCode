// First run (13): no provider has a key yet. Paste one; the server checks it with the provider and
// saves it in ~/.hierieschat/config.json, as "h-chat login" does. The key leaves this component's
// state as soon as it has been sent; the page only ever sees the masked form.
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Eye, EyeOff, ExternalLink, Loader2, Lock } from 'lucide-react';
import { api, ApiError, type ProviderInfo } from '../api';
import { desktop, words } from '../platform';
import { LogoMark } from './Logo';

const HINTS: Record<string, { prefix?: string; steps: string[] }> = {
  nvidia: { prefix: 'nvapi-', steps: ['Open any model and click Get API Key'] },
  openai: { prefix: 'sk-', steps: ['Create a new secret key'] },
  anthropic: { prefix: 'sk-ant-', steps: ['Create a key under API keys'] },
  openrouter: { prefix: 'sk-or-', steps: ['Create a key'] },
  groq: { prefix: 'gsk_', steps: ['Create an API key'] },
};

export function FirstRun({ preferred, onConnected, onBack }: { preferred: string | null; onConnected: () => void; /** The desktop app gets here from "Choose a model", where a key is one of three ways. */ onBack?: () => void }) {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [id, setId] = useState(preferred ?? 'nvidia');
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [state, setState] = useState<'idle' | 'checking' | 'refused' | 'error'>('idle');
  const [msg, setMsg] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { api.providers().then((r) => setProviders(r.providers.filter((p) => p.needsKey && !p.search))).catch(() => {}); }, []);
  useEffect(() => { input.current?.focus(); }, [id]);
  const p = providers.find((x) => x.id === id);
  const name = p?.name ?? 'NVIDIA NIM';
  const short = id === 'nvidia' ? 'NVIDIA' : name;
  const hint = HINTS[id] ?? { steps: ['Create an API key'] };
  const site = p?.site ?? (id === 'nvidia' ? 'https://build.nvidia.com' : null);

  const connect = async () => {
    const k = key.trim();
    if (!k) return;
    setState('checking'); setMsg(null);
    try {
      await api.putKey(id, k);
      setKey('');
      onConnected();
    } catch (e) {
      setKey(''); // never keep the key after the request
      const refused = e instanceof ApiError && e.status === 400 && /refused/.test(e.message);
      setState(refused ? 'refused' : 'error');
      setMsg(refused ? `${short} refused this key. Check that you copied all of it.` : e instanceof Error ? e.message : String(e));
      input.current?.focus();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-8">
      <section aria-labelledby="first-run-title" className="w-full max-w-[560px] rounded-[20px] border border-border bg-surface px-10 py-10 shadow-composer">
        {onBack ? <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-[14px] text-muted hover:text-text"><ArrowLeft size={15} />Other ways to start</button> : <LogoMark size={56} />}
        <h1 id="first-run-title" className="mt-6 font-display text-[28px] font-semibold tracking-tight">{onBack ? 'Use an API key' : 'Welcome to HieriesCode'}</h1>
        <p className="mt-2 text-[15px] text-muted">{onBack ? 'The key goes only to the provider it belongs to.' : 'HieriesCode needs a model provider to work.'}{id === 'nvidia' ? ' NVIDIA NIM is free to start.' : ''}</p>
        <ol className="mt-7 list-decimal space-y-2.5 pl-5 text-[15px]">
          <li>Sign in at {site ? <a href={site} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-gold-text underline-offset-2 hover:underline">{new URL(site).host}<ExternalLink size={13} /></a> : name}</li>
          {hint.steps.map((s) => <li key={s}>{s}</li>)}
          <li>Paste the key below.{hint.prefix && <> It starts with <code className="rounded-[5px] border border-border bg-code px-1.5 py-px font-mono text-[13px]">{hint.prefix}</code></>}</li>
        </ol>
        <form className="mt-7" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <label htmlFor="api-key" className="sr-only">{name} API key</label>
          <div className={`flex items-center rounded-control border bg-surface pr-2 ${state === 'refused' ? 'border-danger' : 'border-border focus-within:border-gold'}`}>
            <input id="api-key" ref={input} type={show ? 'text' : 'password'} autoComplete="off" spellCheck={false}
              value={key} onChange={(e) => { setKey(e.target.value); if (state !== 'checking') { setState('idle'); setMsg(null); } }}
              disabled={state === 'checking'} placeholder={`${name} API key`} aria-invalid={state === 'refused'} aria-describedby="key-msg"
              className="min-w-0 flex-1 bg-transparent px-4 py-3 font-mono text-[14px] outline-none" />
            <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide key' : 'Show key'} className="rounded-control p-1.5 text-muted hover:text-text">
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          <p id="key-msg" role={msg ? 'alert' : undefined} className={`mt-2 min-h-[1.25rem] text-[13px] ${state === 'refused' || state === 'error' ? 'text-danger' : 'text-muted'}`}>{msg ?? ''}</p>
          <button type="submit" disabled={!key.trim() || state === 'checking'}
            className="mt-1 flex w-full items-center justify-center gap-2 rounded-control bg-primary py-3 text-[15px] font-medium text-on-primary disabled:opacity-60">
            {state === 'checking' ? <><Loader2 size={16} className="animate-spin" />Checking with {short}…</> : `Connect ${short}`}
          </button>
        </form>
        <div className="relative mt-4 text-center">
          <button type="button" onClick={() => setChoosing(!choosing)} aria-expanded={choosing} className="inline-flex items-center gap-1.5 text-[14px] text-muted hover:text-text">
            Use a different provider<ChevronDown size={15} />
          </button>
          {choosing && (
            <ul className="mx-auto mt-2 max-w-xs rounded-card border border-border bg-surface p-1.5 text-left shadow-composer" aria-label="Providers">
              {providers.filter((x) => x.id !== id && !x.id.startsWith('nvidia-')).map((x) => (
                <li key={x.id}>
                  <button type="button" onClick={() => { setId(x.id); setChoosing(false); setState('idle'); setMsg(null); setKey(''); }}
                    className="w-full rounded-control px-3 py-2 text-[14px] hover:bg-gold-tint">{x.name}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="mt-7 flex items-center justify-center gap-2 border-t border-border pt-6 text-[13px] text-muted">
          <Lock size={13} />{desktop ? `${words.lock.replace(/^e/, 'E')}, and kept only on this computer.` : <>Saved only on this computer, in <span className="font-mono">~/.hierieschat/config.json</span>.</>}
        </p>
      </section>
    </div>
  );
}
