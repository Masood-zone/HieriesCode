// The keyboard shortcut sheet: ? (outside a text box) or Ctrl+/ opens it; also from Settings.
import { X } from 'lucide-react';
import { useDialog } from './useDialog';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Ctrl';

export const SHORTCUTS: { group: string; items: [keys: string[], what: string][] }[] = [
  { group: 'Message box', items: [
    [['Enter'], 'Send'],
    [['Shift', 'Enter'], 'New line'],
    [['/'], 'Commands and skills'],
    [['@'], 'Attach a file or folder'],
    [['Shift', 'Tab'], 'Switch mode: Auto, Manual, Plan'],
    [['Esc', 'Esc'], 'Rewind (in an empty message box)'],
  ] },
  { group: 'While HieriesCode works', items: [
    [['Esc'], 'Stop the reply'],
    [['1', '2', '3'], 'Pick an option on an approval or plan card'],
  ] },
  { group: 'Anywhere', items: [
    [[MOD, 'K'], 'Search sessions'],
    [[MOD, 'B'], 'Hide or show the sidebar'],
    [['?'], 'This list'],
    [['Esc'], 'Close a menu or dialog'],
  ] },
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { ref, onKeyDown } = useDialog(onClose);
  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" onKeyDown={onKeyDown}
        className="animate-pop-center w-full max-w-[560px] overflow-hidden rounded-[20px] border border-border bg-surface shadow-composer">
        <div className="flex items-start px-7 pt-6">
          <h2 id="shortcuts-title" className="flex-1 font-display text-[22px] font-semibold">Keyboard shortcuts</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-control p-1.5 text-muted hover:bg-sidebar hover:text-text"><X size={18} /></button>
        </div>
        <div className="max-h-[70vh] space-y-5 overflow-y-auto px-7 pt-3 pb-7">
          {SHORTCUTS.map((g) => (
            <section key={g.group}>
              <h3 className="mb-1.5 text-[13px] font-medium text-muted">{g.group}</h3>
              <dl className="divide-y divide-border rounded-card border border-border">
                {g.items.map(([keys, what]) => (
                  <div key={what} className="flex items-center gap-4 px-4 py-2.5 text-[14px]">
                    <dt className="flex shrink-0 gap-1">{keys.map((k, i) => <kbd key={i} className="min-w-[1.8em] rounded border border-border bg-bg px-1.5 py-0.5 text-center font-mono text-[12px]">{k}</kbd>)}</dt>
                    <dd className="text-muted">{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
