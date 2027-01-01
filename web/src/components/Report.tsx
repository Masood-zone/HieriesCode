// "Report this reply": a problem with something the AI wrote. It opens a filled-in GitHub issue in the
// user's browser; nothing is sent from here, and the reply itself is only added when they ask for it.
import { useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { LINKS, openLink } from '../links';
import { words } from '../platform';
import { Backdrop } from './Motion';
import { useDialog } from './useDialog';

export const REASONS = ['Harmful or offensive', 'Unsafe code or command', 'Wrong or misleading', 'Something else'] as const;
const MAX_REPLY = 3000; // longer addresses are cut off by browsers and GitHub

export function reportUrl({ reason, details, reply, model, version }: { reason: string; details: string; reply: string | null; model: string | null; version: string | null }): string {
  const body = [
    `**What is wrong:** ${reason}`,
    details.trim() || null,
    reply ? `**The reply:**\n\n${(reply.length > MAX_REPLY ? `${reply.slice(0, MAX_REPLY)}…` : reply).replace(/^/gm, '> ')}` : null,
    `Model: ${model ?? 'unknown'}${version ? ` · HieriesCode for ${words.name} ${version}` : ''}`,
  ].filter(Boolean).join('\n\n');
  return `${LINKS.issues}/new?${new URLSearchParams({ title: `AI reply report: ${reason}`, body }).toString()}`;
}

export function ReportDialog({ reply, model, version, onClose }: { reply: string; model: string | null; version: string | null; onClose: () => void }) {
  const { ref, onKeyDown } = useDialog(onClose);
  const [reason, setReason] = useState<string>(REASONS[0]);
  const [details, setDetails] = useState('');
  const [include, setInclude] = useState(false);
  return (
    <Backdrop onClose={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="report-title" onKeyDown={onKeyDown} className="w-full max-w-[520px] rounded-[20px] border border-border bg-surface px-7 py-6 shadow-composer">
        <div className="flex items-start">
          <h2 id="report-title" className="flex-1 font-display text-[20px] font-semibold">Report this reply</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-control p-1.5 text-muted hover:bg-sidebar hover:text-text"><X size={18} /></button>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); openLink(reportUrl({ reason, details, reply: include ? reply : null, model, version })); onClose(); }}>
          <fieldset className="mt-3 space-y-2">
            <legend className="mb-2 text-[14px] text-muted">What is wrong with it?</legend>
            {REASONS.map((r) => (
              <label key={r} className="flex items-center gap-2.5 text-[14px]"><input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="accent-gold-text" />{r}</label>
            ))}
          </fieldset>
          <label className="mt-4 block text-[14px] text-muted" htmlFor="report-details">Anything to add? (optional)</label>
          <textarea id="report-details" value={details} onChange={(e) => setDetails(e.target.value)} rows={3} maxLength={1500} className="mt-1.5 w-full resize-none rounded-control border border-border bg-bg px-3 py-2 text-[14px] outline-none focus:border-gold" />
          <label className="mt-3 flex items-start gap-2.5 text-[14px]"><input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} className="mt-1 accent-gold-text" /><span>Include the reply’s text<span className="block text-[13px] text-muted">Leave this off if it shows private code.</span></span></label>
          <p className="mt-4 text-[13px] text-muted">This opens a filled-in issue on GitHub in your browser. Issues are public and need a GitHub account. Nothing is sent until you submit it there.</p>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-control px-4 py-2 text-[14px]">Cancel</button>
            <button type="submit" className="inline-flex items-center gap-2 rounded-control bg-primary px-4 py-2 text-[14px] font-medium text-on-primary">Continue on GitHub<ExternalLink size={14} /></button>
          </div>
        </form>
      </div>
    </Backdrop>
  );
}
