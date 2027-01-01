// The model picker (17): models grouped by provider with context, vision and tool badges, effort,
// show thinking, and "Browse all models from a provider…". Keyboard: type to search, ↑↓, Enter, Esc.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Search } from 'lucide-react';
import { api, type ModelGroup, type ModelInfo, type SessionInfo } from '../api';

const ACRONYMS = new Set(['glm', 'gpt', 'vl', 'llm', 'ai', 'oss', 'r1', 'moe', 'it']);
/** "moonshotai/kimi-k3.1-pro" → "Kimi K3.1 Pro". */
export function modelLabel(id: string): string {
  const base = id.split('/').pop() ?? id;
  return base.split(/[-_]/).filter(Boolean)
    .map((w) => (/^\d/.test(w) || /^[a-z]\d/i.test(w) || ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
}
const fmtCtx = (n: number | null) => (n ? (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}K`) : null);

export function ModelPicker({ info, onClose, onChanged, below = false, browseFirst = null }: { /** Open on one provider's full list. */ browseFirst?: { id: string; name: string } | null; info: SessionInfo; onClose: () => void; onChanged: (s: SessionInfo) => void; below?: boolean }) {
  const [groups, setGroups] = useState<ModelGroup[] | null>(null);
  const [browse, setBrowse] = useState<{ id: string; name: string; models: ModelInfo[] | null; error?: string } | null>(null);
  const [choosingProvider, setChoosingProvider] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => { api.models(info.id).then((r) => setGroups(r.groups)).catch((e) => setErr(String(e?.message ?? e))); }, [info.id]);
  useEffect(() => { search.current?.focus(); }, [browse, choosingProvider]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!panel.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [onClose]);

  const visible: ModelGroup[] = useMemo(() => {
    const src = browse ? [{ id: browse.id, name: browse.name, local: false, models: browse.models ?? [] }] : groups ?? [];
    const needle = q.toLowerCase();
    return src.map((g) => ({ ...g, models: g.models.filter((m) => !needle || m.id.toLowerCase().includes(needle) || modelLabel(m.id).toLowerCase().includes(needle)) })).filter((g) => g.models.length);
  }, [groups, browse, q]);
  const flat = visible.flatMap((g) => g.models);
  const active = Math.min(sel, Math.max(0, flat.length - 1));
  useEffect(() => { setSel(0); }, [q, browse]);

  const choose = async (m: ModelInfo) => {
    setErr(null);
    try { onChanged(await api.setModel(info.id, m.spec)); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const setting = async (s: { effort?: string | null; thinking?: boolean }) => {
    try { onChanged(await api.setSettings(info.id, s)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const openBrowse = async (g: { id: string; name: string }) => {
    setChoosingProvider(false); setQ('');
    setBrowse({ id: g.id, name: g.name, models: null });
    try { const r = await api.providerModels(g.id); setBrowse({ id: g.id, name: g.name, models: r.models }); }
    catch (e) { setBrowse({ id: g.id, name: g.name, models: [], error: e instanceof Error ? e.message : String(e) }); }
  };

  useEffect(() => { if (browseFirst) void openBrowse(browseFirst); }, [browseFirst?.id]);

  let index = -1;
  return (
    <div ref={panel} role="dialog" aria-label="Choose a model"
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); if (browse || choosingProvider) { setBrowse(null); setChoosingProvider(false); } else onClose(); }
        if (choosingProvider) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setSel((active + 1) % Math.max(1, flat.length)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setSel((active + flat.length - 1) % Math.max(1, flat.length)); }
        if (e.key === 'Enter' && flat[active]) { e.preventDefault(); void choose(flat[active]); }
      }}
      className={`animate-pop absolute ${below ? 'top-full mt-2' : 'bottom-full mb-2'} left-0 z-30 flex max-h-[70vh] w-[540px] max-w-full flex-col overflow-hidden rounded-card border border-border bg-surface shadow-composer`}>
      <div className="border-b border-border p-3">
        {(browse || choosingProvider) && (
          <button type="button" onClick={() => { setBrowse(null); setChoosingProvider(false); }} className="mb-2 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-text">
            <ArrowLeft size={14} />{browse ? `All models from ${browse.name}` : 'Choose a provider'}
          </button>
        )}
        {!choosingProvider && (
          <label className="flex items-center gap-2.5 rounded-control border border-border bg-bg px-3 py-2">
            <Search size={15} className="text-muted" />
            <span className="sr-only">Search models</span>
            <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
          </label>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5" role="listbox" aria-label="Models">
        {choosingProvider ? (groups ?? []).filter((g) => !g.local || true).map((g) => (
          <button key={g.id} type="button" onClick={() => openBrowse(g)} className="flex w-full items-center justify-between rounded-control px-3 py-2.5 text-left text-[14px] hover:bg-gold-tint">
            {g.name}<span className="text-[12px] text-faint">{g.local ? 'local' : ''}</span>
          </button>
        )) : (
          <>
            {!groups && !err && <p className="px-3 py-4 text-[14px] text-muted">Loading models…</p>}
            {browse && browse.models === null && <p className="px-3 py-4 text-[14px] text-muted">Asking {browse.name} for its models…</p>}
            {browse?.error && <p className="px-3 py-3 text-[13px] text-danger">{browse.error}</p>}
            {visible.map((g) => (
              <section key={g.id}>
                <h3 className="px-3 pt-2.5 pb-1 text-[11.5px] font-semibold tracking-wide text-muted uppercase">{g.name}{g.local ? ' · local' : ''}</h3>
                {g.models.map((m) => {
                  index++;
                  const i = index;
                  const current = m.spec === info.model;
                  return (
                    <div key={m.spec} role="option" aria-selected={i === active} aria-current={current || undefined}
                      onMouseEnter={() => setSel(i)} onClick={() => choose(m)}
                      className={`flex cursor-pointer items-center gap-3 rounded-control px-3 py-2 ${i === active ? 'bg-gold-tint' : ''} ${!m.tools ? 'opacity-60' : ''}`}>
                      <span className="w-4 shrink-0">{current && <Check size={15} className="text-gold-text" />}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium">{modelLabel(m.id)}</span>
                        <span className="block truncate font-mono text-[12px] text-muted">{m.id}</span>
                      </span>
                      <span className="flex shrink-0 gap-1.5">
                        {fmtCtx(m.context) && <Badge>{fmtCtx(m.context)}</Badge>}
                        {m.vision && <Badge>vision</Badge>}
                        <Badge>{m.tools ? 'tools' : 'no tools'}</Badge>
                      </span>
                    </div>
                  );
                })}
              </section>
            ))}
            {groups && !visible.length && !browse && <p className="px-3 py-4 text-[14px] text-muted">No model matches "{q}".</p>}
          </>
        )}
      </div>

      {!browse && !choosingProvider && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
            {info.effortLevels.length > 0 ? (
              <div>
                <p className="mb-1.5 text-[13px] font-medium">Effort <span className="font-normal text-muted">{info.effort ?? 'Default'}</span></p>
                <div role="radiogroup" aria-label="Effort" className="inline-flex rounded-control border border-border bg-bg p-0.5">
                  {[null, ...info.effortLevels].map((lv) => (
                    <button key={lv ?? 'default'} type="button" role="radio" aria-checked={info.effort === lv} onClick={() => setting({ effort: lv })}
                      className={`rounded-[6px] px-2.5 py-1 text-[13px] capitalize transition-colors duration-200 ${info.effort === lv ? 'bg-primary text-on-primary' : 'text-muted hover:text-text'}`}>{lv ?? 'Default'}</button>
                  ))}
                </div>
              </div>
            ) : <p className="text-[13px] text-muted">This model has no effort setting.</p>}
            <div className="text-right">
              <label className="inline-flex cursor-pointer items-center gap-2.5 text-[13px] font-medium">
                Show thinking
                <button type="button" role="switch" aria-checked={info.thinking} onClick={() => setting({ thinking: !info.thinking })}
                  className={`relative h-5 w-9 rounded-full transition-colors ${info.thinking ? 'bg-primary' : 'bg-border'}`}>
                  <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-surface transition-all ${info.thinking ? 'left-[18px]' : 'left-0.5'}`} />
                </button>
              </label>
              {info.thinking && info.autoThinking && <p className="mt-1 text-[12px] text-muted">Quick edits skip thinking automatically</p>}
            </div>
          </div>
          <button type="button" onClick={() => setChoosingProvider(true)} className="border-t border-border px-4 py-2.5 text-left text-[13px] font-medium text-gold-text hover:bg-gold-tint">
            Browse all models from a provider…
          </button>
        </>
      )}
      {err && <p role="alert" className="border-t border-border px-4 py-2 text-[13px] text-danger">{err}</p>}
    </div>
  );
}

const Badge = ({ children }: { children: React.ReactNode }) => <span className="rounded-[5px] border border-border px-1.5 py-px font-mono text-[11px] text-muted">{children}</span>;
