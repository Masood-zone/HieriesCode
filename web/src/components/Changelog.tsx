// The changelog dialog: what each release added and what it updated.
import { Plus, RefreshCw, X } from 'lucide-react';
import { CHANGELOG, BUILD_VERSION } from '../changelog';
import { useDialog } from './useDialog';

function List({ title, icon, items, tone }: { title: string; icon: React.ReactNode; items: string[]; tone: string }) {
  if (!items.length) return null;
  return (
    <section className="mt-3">
      <h4 className={`mb-1 flex items-center gap-1.5 text-[12px] font-semibold tracking-wide uppercase ${tone}`}>{icon}{title}</h4>
      <ul className="space-y-1 text-[14px] text-text">
        {items.map((t) => <li key={t} className="flex gap-2"><span aria-hidden className="mt-[0.55em] h-1 w-1 shrink-0 rounded-full bg-faint" />{t}</li>)}
      </ul>
    </section>
  );
}

export function ChangelogDialog({ onClose }: { onClose: () => void }) {
  const { ref, onKeyDown } = useDialog(onClose);
  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="changelog-title" onKeyDown={onKeyDown}
        className="animate-pop-center w-full max-w-[600px] overflow-hidden rounded-[20px] border border-border bg-surface shadow-composer">
        <div className="flex items-start px-7 pt-6">
          <h2 id="changelog-title" className="flex-1 font-display text-[22px] font-semibold">What’s new</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-control p-1.5 text-muted hover:bg-sidebar hover:text-text"><X size={18} /></button>
        </div>
        <div className="max-h-[70vh] space-y-6 overflow-y-auto px-7 pt-3 pb-7">
          {CHANGELOG.map((r) => (
            <article key={r.version} aria-label={`Version ${r.version}`}>
              <div className="flex items-baseline gap-2">
                <h3 className="font-display text-[17px] font-semibold">v{r.version}</h3>
                {r.version === BUILD_VERSION && <span className="rounded-full border border-gold/40 bg-gold-tint px-2 text-[11px] font-medium text-gold-text">Current</span>}
                <time className="ml-auto text-[12px] text-faint" dateTime={r.date}>{r.date}</time>
              </div>
              <p className="mt-0.5 text-[14px] text-muted">{r.summary}</p>
              <List title="Added" icon={<Plus size={12} />} items={r.added} tone="text-success" />
              <List title="Updated" icon={<RefreshCw size={12} />} items={r.updated} tone="text-gold-text" />
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
