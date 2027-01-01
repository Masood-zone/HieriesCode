// States (10, 20c–f): retry countdown, lost connection, update available, no key for this model,
// an empty project folder.
import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { Clock, FolderOpen, KeyRound, WifiOff, X } from 'lucide-react';
import { api } from '../api';
import { desktop } from '../platform';

/** Rate limited or a failed request: "retrying in 7s" with a draining bar (10b). */
export function RetryBanner({ until, reason, provider, skew }: { until: number; reason: string; provider: string | null; skew: number }) {
  const [now, setNow] = useState(() => Date.now() + skew);
  const [total] = useState(() => Math.max(1, until - (Date.now() + skew)));
  useEffect(() => { const t = setInterval(() => setNow(Date.now() + skew), 250); return () => clearInterval(t); }, [skew]);
  const left = Math.max(0, until - now);
  const limited = /429|rate|too many/i.test(reason);
  return (
    <div role="status" className="mb-2 overflow-hidden rounded-card border border-gold/50 bg-gold-tint">
      <div className="flex items-center gap-3 px-4 py-2.5 text-[14px] text-gold-text">
        <Clock size={16} />
        <span className="min-w-0 flex-1 truncate">{limited ? `Rate limited${provider ? ` by ${provider}` : ''}` : reason} · retrying in {Math.ceil(left / 1000)}s</span>
        <span className="shrink-0 text-[12px]">Auto-retry · Esc to stop</span>
      </div>
      <div className="h-1 bg-gold/20"><div className="h-full bg-gold-text transition-[width] duration-200" style={{ width: `${(left / total) * 100}%` }} /></div>
    </div>
  );
}

/** The event stream dropped (10d). closed: the server refused us (restarted, so the token changed). */
export function DisconnectedBanner({ closed, onRetry }: { closed: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="mb-2 flex items-center gap-3 rounded-card border border-danger/30 bg-danger-tint px-4 py-3 text-[14px] text-danger">
      <WifiOff size={17} className="shrink-0" />
      <span className="flex-1">{desktop ? 'HieriesCode’s engine stopped. Restarting it…' : closed ? 'h-chat web stopped or restarted. Start it again and open the new link it prints.' : 'Lost connection to h-chat web on this computer. Reconnecting…'}</span>
      {!closed && <button type="button" onClick={onRetry} className="rounded-control border border-border bg-surface px-3 py-1.5 font-medium text-text">Retry</button>}
    </div>
  );
}

/** Desktop, after "Not now": nothing answers yet. */
export function NoModelBanner({ onChoose }: { onChoose: () => void }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-3 rounded-card border border-gold/50 bg-gold-tint px-4 py-3 text-[14px] text-gold-text">
      <span className="min-w-0 flex-1">Choose a model to start: one on this computer, or an online provider.</span>
      <button type="button" onClick={onChoose} className="rounded-control bg-primary px-3 py-1.5 font-medium text-on-primary">Choose a model</button>
    </div>
  );
}

/** "No key for Groq. Add one in Settings to use llama-4-70b." (20e) */
export function NoKeyBanner({ provider, model, onSettings, onModel }: { provider: string; model: string; onSettings: () => void; onModel: () => void }) {
  return (
    <div role="alert" className="mb-2 flex flex-wrap items-center gap-3 rounded-card border border-danger/30 bg-danger-tint px-4 py-3 text-[14px] text-danger">
      <KeyRound size={17} className="shrink-0" />
      <span className="min-w-0 flex-1">No key for {provider}. Add one in Settings to use {model}, or pick another model.</span>
      <button type="button" onClick={onModel} className="rounded-control border border-border bg-surface px-3 py-1.5 font-medium text-text">Choose model</button>
      <button type="button" onClick={onSettings} className="rounded-control bg-primary px-3 py-1.5 font-medium text-on-primary">Open settings</button>
    </div>
  );
}

declare const __APP_VERSION__: string | undefined;
const BUILD_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : null;

type UpdateState =
  | { s: 'idle' }
  | { s: 'available'; version: string }
  | { s: 'updating' }
  | { s: 'restarting'; to: string; waiting: boolean }
  | { s: 'manual'; to: string }
  | { s: 'ready'; to: string }
  | { s: 'stale'; running: string }
  | { s: 'error'; message: string; hint?: string };

const FALLBACK = 'h-chat update';
const POLL_MS = 1500;
const POLL_GIVE_UP_MS = 3 * 60_000;

/**
 * Update toast: "Update available" → Update now → progress → "Updated to vY. Restarting…" → the server
 * comes back → "Updated to vY" with Reload. Without the supervisor the server can't restart itself, so it says how.
 */
export function UpdateToast() {
  const [st, setSt] = useState<UpdateState>({ s: 'idle' });
  const [hidden, setHidden] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => {
    api.update().then((r) => {
      if (BUILD_VERSION && r.running && r.running !== BUILD_VERSION) setSt({ s: 'stale', running: r.running });
      else if (r.available) setSt({ s: 'available', version: r.version ?? '' });
    }).catch(() => {});
  }, []);

  const pollUntil = (to: string, waiting: boolean) => {
    const started = Date.now();
    setSt({ s: 'restarting', to, waiting });
    const tick = async () => {
      let r: Awaited<ReturnType<typeof api.update>> | null = null;
      try { r = await api.update(false); } catch { /* the server is restarting */ }
      if (r && r.running === to) return setSt({ s: 'ready', to });
      if (Date.now() - started > POLL_GIVE_UP_MS) {
        return setSt({ s: 'error', message: `The server did not come back after updating to v${to}.`, hint: 'Stop h-chat web and start it again.' });
      }
      if (r) setSt({ s: 'restarting', to, waiting: r.restartPending });
      timer.current = setTimeout(tick, POLL_MS);
    };
    timer.current = setTimeout(tick, POLL_MS);
  };

  const run = async () => {
    setSt({ s: 'updating' });
    try {
      const r = await api.runUpdate();
      if (!r.ok) return setSt({ s: 'error', message: r.error ?? 'The update failed.', hint: r.hint });
      if (!r.changed) return setHidden(true);
      if (!r.restartable) return setSt({ s: 'manual', to: r.to });
      pollUntil(r.to, r.turnsRunning);
    } catch (e) {
      setSt({ s: 'error', message: e instanceof Error ? e.message : 'The update failed.', hint: FALLBACK });
    }
  };

  if (st.s === 'idle' || hidden) return null;
  const mono = (t: string) => <span className="font-mono text-gold-text">{t}</span>;
  const btn = 'rounded-control bg-primary px-3 py-1.5 font-medium text-on-primary disabled:opacity-60';
  let body: React.ReactNode;
  switch (st.s) {
    case 'available':
      body = <><span>Update available{st.version ? <> · v{st.version}</> : null}</span><button type="button" className={btn} onClick={run}>Update now</button></>;
      break;
    case 'updating':
      body = <span>Updating… this can take a minute. Keep this page open.</span>;
      break;
    case 'restarting':
      body = <span>Updated to v{st.to}. {st.waiting ? 'Restarting when running replies finish…' : 'Restarting…'}</span>;
      break;
    case 'manual':
      body = <span>Updated to v{st.to}. Stop {mono('h-chat web')} (Ctrl+C) and start it again to use it.</span>;
      break;
    case 'ready':
      body = <><span>Updated to v{st.to}</span><button type="button" className={btn} onClick={() => window.location.reload()}>Reload</button></>;
      break;
    case 'stale':
      body = <><span>A newer version (v{st.running}) is running</span><button type="button" className={btn} onClick={() => window.location.reload()}>Reload</button></>;
      break;
    case 'error':
      body = <span className="text-danger">{st.message}{' '}<span className="text-text">{st.hint ? <>Or run {mono(st.hint)} in a terminal, then restart {mono('h-chat web')}.</> : null}</span></span>;
      break;
  }
  return (
    <div role="status" className="fixed right-6 bottom-6 z-50 flex max-w-[34rem] items-center gap-3 rounded-card border border-border bg-surface px-4 py-3 text-[14px] shadow-composer">
      <span className={`h-2 w-2 shrink-0 rounded-full ${st.s === 'error' ? 'bg-danger' : 'bg-gold-text'}`} />
      {body}
      {st.s !== 'updating' && st.s !== 'restarting' && (
        <button type="button" aria-label="Dismiss" onClick={() => setHidden(true)} className="rounded-control p-1 text-muted hover:text-text"><X size={14} /></button>
      )}
    </div>
  );
}

/** An empty folder (20f). Templates are out of scope: the user describes what to build. */
export function EmptyProject({ folder }: { folder: string }) {
  return (
    <section className="mt-10 w-full rounded-card border border-border bg-surface px-8 py-8 text-center">
      <FolderOpen size={22} className="mx-auto text-muted" />
      <h2 className="mt-3 font-display text-[20px] font-semibold">This folder is empty</h2>
      <p className="mt-1 text-[14px] text-muted">Describe what to build in {folder} and HieriesCode will set it up: the stack, the first files and how to run it.</p>
    </section>
  );
}
