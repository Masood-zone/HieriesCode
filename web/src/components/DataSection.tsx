// Settings > General in the desktop app: what may leave this computer, and deleting what was recorded.
import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api } from '../api';
import { LINKS } from '../links';
import { WHAT_IS_SENT } from './Consent';
import { Backdrop, Presence } from './Motion';
import { Toggle } from './Toggle';
import { useDialog } from './useDialog';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function DataSection({ onConsent }: { onConsent: () => void }) {
  const [online, setOnline] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.consent().then((r) => setOnline(r.online)).catch((e) => setErr(errText(e))); }, []);
  const change = (yes: boolean) => { setErr(null); api.setConsent(yes).then((r) => { setOnline(r.online); onConsent(); }).catch((e) => setErr(errText(e))); };
  return (
    <section className="mt-10">
      <h2 className="mb-3 font-display text-[18px] font-semibold">Your data</h2>
      <div className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
        {online !== null && <Toggle label="Send messages to online providers" note={`When the model you chose is online, its provider gets ${WHAT_IS_SENT}. When this is off, only models on this computer answer.`} on={online} onChange={change} />}
        <div className="flex items-start justify-between gap-6 px-5 py-4">
          <div><p className="text-[15px] font-medium">Delete my HieriesCode data</p><p className="mt-0.5 text-[13px] text-muted">Conversations, attached files, screenshots, saved plans and API keys on this computer.</p></div>
          <button type="button" onClick={() => setAsking(true)} className="mt-1 shrink-0 rounded-control border border-border px-3 py-1.5 text-[13px] font-medium text-danger hover:border-danger">Delete…</button>
        </div>
      </div>
      {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
      <p className="mt-3 text-[13px] text-muted">Everything is kept on this computer. <a href={LINKS.privacy} target="_blank" rel="noopener noreferrer" className="text-gold-text underline-offset-2 hover:underline">Privacy policy</a></p>
      <Presence>{asking && <DeleteDialog key="delete" onClose={() => setAsking(false)} />}</Presence>
    </section>
  );
}

function DeleteDialog({ onClose }: { onClose: () => void }) {
  const { ref, onKeyDown } = useDialog(onClose);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true); setErr(null);
    try {
      const { left } = await api.deleteData();
      if (left.length) { setErr(`Some files are in use and could not be deleted: ${left.join(', ')} in .hierieschat in your home folder. Close programs that use them and try again.`); setBusy(false); return; }
      try { localStorage.clear(); } catch { /* nothing kept */ }
      window.location.reload();
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  return (
    <Backdrop onClose={onClose}>
      <div ref={ref} role="alertdialog" aria-modal="true" aria-labelledby="delete-title" aria-describedby="delete-what" onKeyDown={onKeyDown} className="w-full max-w-[480px] rounded-[20px] border border-border bg-surface px-7 py-6 shadow-composer">
        <h2 id="delete-title" className="font-display text-[20px] font-semibold">Delete your HieriesCode data?</h2>
        <div id="delete-what" className="mt-2 space-y-2.5 text-[14px] text-muted">
          <p>This deletes every conversation, attached file, screenshot, saved plan and API key, for all projects. <strong className="font-semibold text-text">It can’t be undone.</strong></p>
          <p>h-chat in the terminal uses the same data, so it goes there too.</p>
          <p>Your project files stay. So do the settings, skills, commands, agents and MCP servers you made, in <span className="font-mono">.hierieschat</span> in your home folder.</p>
        </div>
        {err && <p role="alert" className="mt-3 text-[13px] text-danger">{err}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-control px-4 py-2 text-[14px]">Keep it</button>
          <button type="button" disabled={busy} onClick={() => { void remove(); }} className="inline-flex items-center gap-2 rounded-control bg-danger px-4 py-2 text-[14px] font-medium text-bg disabled:opacity-60"><Trash2 size={14} />{busy ? 'Deleting…' : 'Delete everything'}</button>
        </div>
      </div>
    </Backdrop>
  );
}
