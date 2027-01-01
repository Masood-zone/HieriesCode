// Asked once in the desktop app, before the first message goes to an online provider. The engine
// refuses to send anything until it is answered (src/online.js); Settings > General takes it back.
import { useState } from 'react';
import { Send } from 'lucide-react';
import { api } from '../api';
import { LINKS } from '../links';

export const WHAT_IS_SENT = 'your messages, and the code, files and command output the agent reads';

export function ConsentCard({ provider, onAgreed, onModel }: { provider: string; onAgreed: () => void; onModel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const agree = async () => {
    setBusy(true); setErr(null);
    try { await api.setConsent(true); onAgreed(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <section aria-labelledby="consent-title" className="mb-3 rounded-card border border-border border-l-[3px] border-l-gold-text bg-surface px-5 py-4 shadow-composer">
      <h2 id="consent-title" className="flex items-center gap-2 font-display text-[16px] font-semibold"><Send size={16} className="text-gold-text" />Send your messages to {provider}?</h2>
      <p className="mt-1.5 text-[14px] text-muted">
        To answer you, HieriesCode sends {WHAT_IS_SENT}, to the online provider of the model you choose: now {provider}, and any other you pick later.
        Their own terms and privacy policy apply. None of it comes to us. Models on this computer send nothing.
      </p>
      {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => { void agree(); }} className="rounded-control bg-primary px-4 py-2 text-[14px] font-medium text-on-primary disabled:opacity-60">Agree and continue</button>
        <button type="button" onClick={onModel} className="rounded-control border border-border px-4 py-2 text-[14px] font-medium hover:border-gold">Use a different model</button>
        <a href={LINKS.privacy} target="_blank" rel="noopener noreferrer" className="ml-auto text-[13px] text-gold-text underline-offset-2 hover:underline">Privacy policy</a>
      </div>
    </section>
  );
}
