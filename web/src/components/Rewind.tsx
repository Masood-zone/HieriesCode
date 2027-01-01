// Rewind to an earlier message (15): files go back to how they were before the chosen message;
// the conversation is kept. Opened with Esc twice in an empty message box, /rewind, or Revert all.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { api, ApiError, type RewindTurn } from '../api';
import { shortAgo } from './Sidebar';
import { useDialog } from './useDialog';
import { Backdrop } from './Motion';

export function RewindDialog({ sessionId, pick = 'newest', onClose }: { sessionId: string; pick?: 'newest' | 'oldest'; onClose: () => void }) {
  const [turns, setTurns] = useState<RewindTurn[] | null>(null);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const dialog = useDialog(onClose);

  useEffect(() => {
    api.turns(sessionId).then((r) => { setTurns(r.turns); setSel(pick === 'oldest' ? Math.max(0, r.turns.length - 1) : 0); }).catch((e) => setErr(String(e?.message ?? e)));
  }, [sessionId, pick]);
  // As the list is drawn, not after: a late focus could land after the user has tabbed to Cancel.
  useLayoutEffect(() => { list.current?.focus(); }, [turns]);

  const chosen = turns?.[sel];
  // Rewinding to a turn also undoes every newer one, so their outside changes count too.
  const conflicts = turns ? [...new Set(turns.slice(0, sel + 1).flatMap((t) => t.conflicts))] : [];
  const files = turns ? [...new Set(turns.slice(0, sel + 1).flatMap((t) => t.files))] : [];

  const rewind = async () => {
    if (!chosen || busy) return;
    setBusy(true); setErr(null);
    try { await api.rewind(sessionId, chosen.id, conflicts.length > 0); onClose(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); setBusy(false); }
  };

  return (
    <Backdrop onClose={onClose}
      onKeyDown={(e) => {
        dialog.onKeyDown(e);
        if (e.defaultPrevented || !turns?.length) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setSel((sel + 1) % turns.length); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setSel((sel + turns.length - 1) % turns.length); }
        if (e.key === 'Enter' && e.target === list.current) { e.preventDefault(); void rewind(); } // not when a button has focus
      }}>
      <div ref={dialog.ref} role="dialog" aria-modal="true" aria-labelledby="rewind-title" className="w-full max-w-[680px] overflow-hidden rounded-[20px] border border-border bg-surface shadow-composer">
        <div className="px-7 pt-7">
          <h2 id="rewind-title" className="font-display text-[22px] font-semibold">Rewind to an earlier message</h2>
          <p className="mt-1.5 text-[15px] text-muted">Files go back to how they were before the message you pick. The conversation is kept.</p>
        </div>
        <div className="px-5 py-4">
          {turns === null && !err && <p className="px-2 py-4 text-muted">Loading…</p>}
          {turns?.length === 0 && <p className="px-2 py-4 text-muted">Nothing to rewind: no file changes in this session yet. (Changes made by commands aren't tracked.)</p>}
          {turns && turns.length > 0 && (
            <ul ref={list} tabIndex={0} role="listbox" aria-label="Messages that changed files" className="max-h-[360px] space-y-1 overflow-y-auto outline-none">
              {turns.map((t, i) => {
                const on = i === sel;
                const inRange = i < sel;
                return (
                  <li key={t.id} role="option" aria-selected={on} onClick={() => setSel(i)}
                    className={`cursor-pointer rounded-card border px-4 py-3 ${on ? 'border-gold bg-gold-tint' : inRange ? 'border-transparent bg-sidebar/60' : 'border-transparent hover:bg-sidebar'}`}>
                    <div className="flex items-center gap-3 text-[15px]">
                      <span className="min-w-0 flex-1 truncate">{t.label || '(changes)'}</span>
                      <span className="shrink-0 text-[13px] text-muted">{shortAgo(new Date(t.at).toISOString())}</span>
                      <span className="shrink-0 font-mono text-[13px]">{t.files.length} file{t.files.length === 1 ? '' : 's'} · <span className="text-success">+{t.added}</span> <span className="text-danger">−{t.removed}</span></span>
                    </div>
                    {on && (
                      <ul className="mt-2 border-l-2 border-gold pl-3 font-mono text-[13px] leading-[1.8]">
                        {[...t.files, ...t.moves].map((f) => <li key={f}>{f}</li>)}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {chosen && sel > 0 && <p className="mt-2 px-2 text-[13px] text-muted">The {sel} newer message{sel === 1 ? "'s" : "s'"} changes are undone too ({files.length} file{files.length === 1 ? '' : 's'} in all).</p>}
          {conflicts.length > 0 && (
            <div role="alert" className="mt-3 flex gap-3 rounded-card border border-border bg-sidebar px-4 py-3 text-[14px]">
              <TriangleAlert size={17} className="mt-0.5 shrink-0 text-gold-text" />
              <p><span className="font-mono">{conflicts.join(', ')}</span> {conflicts.length === 1 ? 'was' : 'were'} changed outside HieriesCode since then. Rewinding overwrites {conflicts.length === 1 ? 'that change' : 'those changes'}.</p>
            </div>
          )}
          {err && <p role="alert" className="mt-3 px-2 text-[13px] text-danger">{err}</p>}
        </div>
        <div className="flex items-center gap-3 border-t border-border bg-bg px-7 py-4">
          <p className="flex-1 text-[12px] text-faint"><kbd className="rounded border border-border bg-surface px-1.5 font-mono">Esc</kbd> <kbd className="rounded border border-border bg-surface px-1.5 font-mono">Esc</kbd> in an empty message box opens this</p>
          <button type="button" onClick={onClose} className="rounded-control px-4 py-2 text-[14px] font-medium hover:bg-sidebar">Cancel</button>
          <button type="button" disabled={!chosen || busy} onClick={() => void rewind()}
            className={`rounded-control px-4 py-2 text-[14px] font-medium text-surface disabled:opacity-40 ${conflicts.length ? 'bg-danger' : 'bg-primary'}`}>
            {conflicts.length ? 'Overwrite and rewind' : 'Rewind files'}
          </button>
        </div>
      </div>
    </Backdrop>
  );
}
