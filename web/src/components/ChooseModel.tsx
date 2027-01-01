// The desktop app's first run: pick what answers. A model on this computer comes first, because it
// needs no account and no key. Everything here can be put off: the rest of the app works without it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, ExternalLink, KeyRound, Loader2, LogIn, Monitor, RotateCw } from 'lucide-react';
import { api, type LocalApp, type SessionInfo } from '../api';
import { LINKS, openLink } from '../links';
import { FirstRun } from './FirstRun';
import { LogoMark } from './Logo';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const card = 'rounded-card border border-border bg-bg px-5 py-4';

export function ChooseModel({ session, onChosen, onOpenRouter, onKey, onLater }: {
  session: SessionInfo;
  /** A local model was picked. */ onChosen: (next: SessionInfo) => void;
  /** Signed in: now they choose one of OpenRouter's models. */ onOpenRouter: () => void;
  /** A key was added. */ onKey: () => void;
  onLater: () => void;
}) {
  const [withKey, setWithKey] = useState(false);
  if (withKey) return <FirstRun preferred={session.provider?.id ?? null} onConnected={onKey} onBack={() => setWithKey(false)} />;
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto p-8">
      <section aria-labelledby="choose-title" className="m-auto w-full max-w-[600px] rounded-[20px] border border-border bg-surface px-10 py-9 shadow-composer">
        <LogoMark size={48} />
        <h1 id="choose-title" className="mt-5 font-display text-[26px] font-semibold tracking-tight">Choose a model</h1>
        <p className="mt-1.5 text-[15px] text-muted">HieriesCode works with the AI model you pick. You can change it at any time.</p>
        <div className="mt-6 space-y-3">
          <LocalModels session={session} onChosen={onChosen} />
          <OpenRouter onDone={onOpenRouter} />
          <button type="button" onClick={() => setWithKey(true)} className={`${card} flex w-full items-center gap-3 text-left hover:border-gold`}>
            <KeyRound size={18} className="shrink-0 text-muted" />
            <span className="flex-1"><span className="block text-[15px] font-medium">Use an API key</span><span className="block text-[13px] text-muted">If you already have one from NVIDIA, OpenAI, Anthropic or another provider.</span></span>
            <ChevronRight size={17} className="text-muted" />
          </button>
        </div>
        <button type="button" onClick={onLater} className="mt-5 w-full rounded-control py-2 text-[14px] text-muted hover:bg-sidebar hover:text-text">Not now, look around first</button>
      </section>
    </div>
  );
}

function LocalModels({ session, onChosen }: { session: SessionInfo; onChosen: (next: SessionInfo) => void }) {
  const [apps, setApps] = useState<LocalApp[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const look = useCallback(() => {
    setApps(null); setErr(null);
    api.localModels().then((r) => setApps(r.apps)).catch((e) => { setApps([]); setErr(errText(e)); });
  }, []);
  useEffect(look, [look]);
  const use = async (spec: string) => {
    setBusy(spec); setErr(null);
    try { onChosen(await api.setModel(session.id, spec)); } catch (e) { setErr(errText(e)); setBusy(null); }
  };
  const running = apps?.filter((a) => a.running) ?? [];
  const usable = running.flatMap((a) => a.models.filter((m) => m.tools !== false).map((m) => ({ ...m, app: a.name })));
  return (
    <div className={card}>
      <div className="flex items-center gap-3">
        <Monitor size={18} className="shrink-0 text-gold-text" />
        <div className="flex-1">
          <h2 className="text-[15px] font-medium">A model on this computer</h2>
          <p className="text-[13px] text-muted">Free, with no account or key. Your messages and code stay here.</p>
        </div>
        <button type="button" onClick={look} disabled={!apps} aria-label="Look again" title="Look again" className="rounded-control p-1.5 text-muted hover:bg-sidebar hover:text-text disabled:opacity-40"><RotateCw size={15} /></button>
      </div>
      <div className="mt-3 text-[14px]" aria-live="polite">
        {!apps && <p className="flex items-center gap-2 text-muted"><Loader2 size={14} className="animate-spin" />Looking for Ollama and LM Studio…</p>}
        {usable.length > 0 && (
          <>
            <ul className="max-h-[190px] overflow-y-auto rounded-control border border-border bg-surface p-1" aria-label="Models on this computer">
              {usable.map((m) => (
                <li key={m.spec}>
                  <button type="button" disabled={!!busy} onClick={() => { void use(m.spec); }} className="flex w-full items-center gap-3 rounded-control px-3 py-2 text-left hover:bg-gold-tint disabled:opacity-60">
                    <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{m.id}</span>
                    <span className="text-[12px] text-muted">{busy === m.spec ? 'Opening…' : m.app}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[13px] text-muted">The agent reads a lot at once. If answers ignore your files, raise the context length in {running.map((a) => a.name).join(' or ')} to 32K or more.</p>
          </>
        )}
        {apps && !usable.length && (
          <>
            <p className="text-muted">{running.length
              ? `${running.map((a) => a.name).join(' and ')} ${running.length > 1 ? 'are' : 'is'} running, but has no model that can use tools, which the agent needs. Download one there, such as a Qwen coder model, then look again.`
              : 'Install one of these free apps, download a model that can use tools in it, then look again.'}</p>
            {!running.length && (
              <div className="mt-3 flex gap-2">
                {([['Ollama', LINKS.ollama], ['LM Studio', LINKS.lmstudio]] as const).map(([name, url]) => (
                  <button key={name} type="button" onClick={() => openLink(url)} className="inline-flex items-center gap-1.5 rounded-control border border-border bg-surface px-3 py-1.5 text-[13px] font-medium hover:border-gold">Get {name}<ExternalLink size={12} /></button>
                ))}
              </div>
            )}
          </>
        )}
        {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
      </div>
    </div>
  );
}

function OpenRouter({ onDone }: { onDone: () => void }) {
  const [waiting, setWaiting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!waiting) return;
    let over = false;
    const timer = setInterval(() => {
      api.signInState().then((r) => {
        if (over || r.state === 'waiting') return;
        setWaiting(false);
        if (r.state === 'done') done.current(); else setErr(r.error ?? 'The sign-in was stopped. Try again.');
      }).catch(() => {});
    }, 800);
    return () => { over = true; clearInterval(timer); };
  }, [waiting]);
  const start = async () => {
    setErr(null);
    try { const { url } = await api.signIn(); setWaiting(true); openLink(url); } catch (e) { setErr(errText(e)); }
  };
  return (
    <div className={card}>
      <div className="flex items-center gap-3">
        <LogIn size={18} className="shrink-0 text-muted" />
        <div className="flex-1">
          <h2 className="text-[15px] font-medium">Sign in with OpenRouter</h2>
          <p className="text-[13px] text-muted">{waiting ? 'Finish signing in in your browser, then come back here.' : 'One account for many online models, some of them free. Opens your browser.'}</p>
        </div>
        {waiting
          ? <button type="button" onClick={() => { setWaiting(false); void api.cancelSignIn().catch(() => {}); }} className="inline-flex items-center gap-2 rounded-control border border-border bg-surface px-3 py-1.5 text-[13px] font-medium"><Loader2 size={13} className="animate-spin" />Cancel</button>
          : <button type="button" onClick={() => { void start(); }} className="rounded-control border border-border bg-surface px-3 py-1.5 text-[13px] font-medium hover:border-gold">Sign in</button>}
      </div>
      {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
    </div>
  );
}
