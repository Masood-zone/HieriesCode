// The mode pill and its slider. Shift+Tab in the composer cycles Auto → Manual → Plan (as in the CLI);
// UltraCode is only reachable from the slider, after a confirmation. The popover holds a slider
// (ModeSlider, also used by Settings → Default mode): drag it, click a stop, or use the arrow keys;
// the description below follows the stop you're on.
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, TriangleAlert } from 'lucide-react';
import type { Mode } from '../api';
import { Ember } from './Ember';
import { Backdrop, Presence } from './Motion';

export const MODES: Mode[] = ['auto', 'manual', 'plan', 'ultracode'];
export const CYCLE: Mode[] = ['auto', 'manual', 'plan'];
export const nextMode = (m: Mode): Mode => CYCLE[(CYCLE.indexOf(m) + 1) % CYCLE.length];

// The same words as MODE_INFO in src/permissions.js.
export const MODE_INFO: Record<Mode, { label: string; pill: string; info: string; dot: string; tone: string }> = {
  auto: { label: 'Auto', pill: 'Auto', info: 'Safe actions run on their own; risky commands ask first.', dot: 'bg-success', tone: 'border-border bg-sidebar text-text' },
  manual: { label: 'Manual', pill: 'Manual', info: 'Every action asks first, reads included.', dot: 'bg-gold', tone: 'border-border bg-sidebar text-text' },
  plan: { label: 'Plan', pill: 'Plan · read-only', info: 'Read-only: explore and write a plan; nothing changes until you approve it.', dot: 'bg-plan', tone: 'border-plan/30 bg-plan-tint text-plan' },
  ultracode: { label: 'UltraCode', pill: 'UltraCode', info: 'Nothing asks; any path, .env files and risky commands allowed.', dot: 'bg-danger', tone: 'border-danger/30 bg-danger-tint text-danger' },
};

/**
 * The mode slider: a track with one stop per mode, a thumb that slides to the selected stop, and
 * the selected mode's description underneath. Dragging previews stops and commits on release;
 * clicking a stop or pressing an arrow key commits right away. Arrow keys move along the stops.
 */
export function ModeSlider({ modes, mode, onSelect, label = 'Permission mode' }: {
  modes: Mode[]; mode: Mode; onSelect: (m: Mode) => void; label?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const radios = useRef<Array<HTMLButtonElement | null>>([]);
  const [drag, setDrag] = useState<number | null>(null); // stop being dragged to, before commit
  const idx = Math.max(0, modes.indexOf(mode));
  const shown = drag ?? idx; // what the track and the description show while dragging
  const pos = (i: number) => (modes.length < 2 ? 0 : (i / (modes.length - 1)) * 100);
  const stopAt = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r?.width) return idx;
    const t = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return Math.round(t * (modes.length - 1));
  };

  const move = (e: React.KeyboardEvent) => {
    let n = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (shown + 1) % modes.length;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (shown + modes.length - 1) % modes.length;
    if (e.key === 'Home') n = 0;
    if (e.key === 'End') n = modes.length - 1;
    if (n < 0) return;
    e.preventDefault();
    onSelect(modes[n]);
    radios.current[n]?.focus();
  };

  return (
    <div role="radiogroup" aria-label={label}>
      <div
        ref={track}
        className="relative mx-2 h-9 cursor-pointer touch-none select-none"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('[role="radio"]')) return; // a stop: its click commits
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(stopAt(e.clientX));
        }}
        onPointerMove={(e) => { if (drag !== null) setDrag(stopAt(e.clientX)); }}
        onPointerUp={() => { if (drag !== null) { const m = modes[drag]; setDrag(null); onSelect(m); } }}
        onPointerCancel={() => setDrag(null)}
      >
        {/* The track and the filled part up to the selected stop. */}
        <div className="absolute top-1/2 h-1.5 w-full -translate-y-1/2 rounded-full bg-border" aria-hidden />
        <div className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-primary transition-all duration-200 ease-out" style={{ width: `${pos(shown)}%` }} aria-hidden />
        {/* The thumb: purely visual, it follows the selected stop. */}
        <span aria-hidden className={`pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-surface shadow-composer transition-all duration-200 ease-out ${drag !== null ? 'scale-110' : ''}`} style={{ left: `${pos(shown)}%` }} />
        {modes.map((m, i) => (
          <button key={m} ref={(el) => { radios.current[i] = el; }} type="button" role="radio" aria-checked={m === mode}
            aria-label={MODE_INFO[m].label} tabIndex={m === mode ? 0 : -1}
            onClick={() => onSelect(m)} onKeyDown={move}
            className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full p-2.5 outline-none focus-visible:outline-2 focus-visible:outline-gold"
            style={{ left: `${pos(i)}%` }}>
            <span aria-hidden className={`block h-3 w-3 rounded-full border-2 transition-all duration-200 ${i <= shown ? 'border-primary bg-primary' : 'border-border bg-surface'} ${i === shown ? 'scale-110' : ''}`} />
          </button>
        ))}
      </div>
      {/* Stop labels under the track; the selected one is highlighted. */}
      <div className="relative mx-2 mt-0.5 h-5" aria-hidden>
        {modes.map((m, i) => (
          <button key={m} type="button" tabIndex={-1} onClick={() => onSelect(m)}
            className={`absolute -translate-x-1/2 rounded px-1 text-[12px] transition-colors ${i === shown ? 'font-medium text-text' : 'text-faint hover:text-muted'} ${m === 'ultracode' && i === shown ? 'text-danger' : ''}`}
            style={{ left: `${pos(i)}%` }}>
            {MODE_INFO[m].label}
          </button>
        ))}
      </div>
      {/* The description follows the stop you're on; it slides up when it changes. */}
      <p key={modes[shown]} className="animate-slide-up mt-2 flex items-start gap-2 text-[13px] leading-snug text-muted">
        {modes[shown] === 'ultracode' ? <Ember size={13} className="mt-0.5 text-danger" /> : <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${MODE_INFO[modes[shown]].dot}`} aria-hidden />}
        {MODE_INFO[modes[shown]].info}
      </p>
    </div>
  );
}

export function ModePill({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const choose = (m: Mode) => {
    if (m === 'ultracode' && mode !== 'ultracode') { setOpen(false); setConfirm(true); return; }
    onChange(m);
    setOpen(false);
    button.current?.focus();
  };

  const info = MODE_INFO[mode];
  return (
    <div ref={wrap} className="relative">
      <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={open} title="Permission mode (Shift+Tab to switch)"
        onClick={() => setOpen(!open)}
        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-medium transition-colors duration-200 ${info.tone}`}>
        {mode === 'ultracode' ? <Ember size={13} /> : <span className={`h-2 w-2 rounded-full transition-colors duration-200 ${info.dot}`} />}{info.pill}<ChevronDown size={13} className="opacity-60" />
      </button>
      {open && (
        <div role="dialog" aria-label="Permission mode"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); button.current?.focus(); } }}
          className="animate-pop absolute bottom-full left-0 z-20 mb-2 w-[340px] rounded-card border border-border bg-surface p-4 shadow-composer">
          <ModeSlider modes={MODES} mode={mode} onSelect={choose} />
          <p className="mt-3 border-t border-border pt-2 text-[12px] text-faint">Shift+Tab in the message box switches Auto → Manual → Plan</p>
        </div>
      )}
      <Presence>{confirm && <UltraConfirm key="ultra" onCancel={() => { setConfirm(false); button.current?.focus(); }} onConfirm={() => { setConfirm(false); onChange('ultracode'); button.current?.focus(); }} />}</Presence>
    </div>
  );
}

function UltraConfirm({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  return (
    <Backdrop onClose={onCancel} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="ultra-title" aria-describedby="ultra-body"
        className="w-full max-w-md rounded-card border border-border bg-surface p-6 shadow-composer">
        <h2 id="ultra-title" className="flex items-center gap-2.5 font-display text-[18px] font-semibold">
          <TriangleAlert size={19} className="text-danger" />Turn on UltraCode?
        </h2>
        <p id="ultra-body" className="mt-3 text-[14px] text-muted">
          Nothing will ask for approval. HieriesCode can run any command, change files outside this project and read
          <span className="font-mono"> .env</span> files. Use it only in a project you can restore.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button ref={cancel} type="button" onClick={onCancel} className="rounded-control border border-border px-4 py-2 text-[14px] font-medium hover:bg-sidebar">Cancel</button>
          <button type="button" onClick={onConfirm} className="rounded-control bg-danger px-4 py-2 text-[14px] font-medium text-surface">Turn on UltraCode</button>
        </div>
      </div>
    </Backdrop>
  );
}
