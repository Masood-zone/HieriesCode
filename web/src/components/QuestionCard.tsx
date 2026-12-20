// The agent's questions (the ask_user tool). It stays in the conversation while the agent waits;
// once answered it shows what was chosen. One step per question (tabs by header), then a review step.
// Keys: ↑/↓ move between options, Space toggles, Enter picks (single choice) and goes on, 1-9 pick
// an option, ←/→ on the tabs switch question, Esc dismisses. Every question also has "Other".
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CircleHelp, X } from 'lucide-react';
import { api, ApiError, type Question, type QuestionAnswer } from '../api';
import type { Item } from '../transcript';
import { Kbd, useNumberKeys } from './Approval';

type QuestionItem = Extract<Item, { kind: 'question' }>;
interface OtherState { on: boolean; text: string }

/** What one question's answer reads like: "Redis, Other: memcached". */
export function describeAnswer(a: QuestionAnswer): string {
  return [...a.selected, ...(a.other ? [`Other: ${a.other}`] : [])].join(', ');
}

export function QuestionCard({ item, sessionId, waiting }: { item: QuestionItem; sessionId: string | null; waiting: boolean }) {
  const qs = item.questions;
  const n = qs.length;
  const hasReview = n > 1;
  const [step, setStep] = useState(0);
  const [sel, setSel] = useState<string[][]>(() => qs.map(() => []));
  const [other, setOther] = useState<OtherState[]>(() => qs.map(() => ({ on: false, text: '' })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<QuestionAnswer[] | null>(null);
  const card = useRef<HTMLElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const open = waiting && item.choice === null && !!sessionId && !sent;
  const onReview = hasReview && step === n;
  const q: Question | undefined = qs[step];

  /** The reply for question i; other text only counts while Other is on. */
  const answerOf = (i: number): QuestionAnswer => {
    const text = other[i].on ? other[i].text.trim() : '';
    return { selected: sel[i], other: text || null };
  };
  const answers = useMemo(() => qs.map((_, i) => answerOf(i)), [qs, sel, other]); // eslint-disable-line react-hooks/exhaustive-deps
  const answered = answers.map((a) => a.selected.length > 0 || a.other !== null);
  const complete = answered.every(Boolean);

  const focusFirst = () => setTimeout(() => {
    const el = group.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"], [role="checkbox"][aria-checked="true"]')
      ?? group.current?.querySelector<HTMLElement>('[data-opt]');
    el?.focus({ preventScroll: true });
  });
  useEffect(() => { if (open && !onReview) focusFirst(); }, [open, step, onReview]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (reply: Parameters<typeof api.answerQuestion>[2], keep: QuestionAnswer[] | null) => {
    if (!sessionId || busy) return;
    setBusy(true); setErr(null);
    try { await api.answerQuestion(sessionId, item.id, reply); setSent(keep ?? []); }
    catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); setBusy(false); }
  };
  const submit = () => { if (complete && open) void send({ answers }, answers); };
  const cancel = () => { if (open) void send({ cancelled: true }, null); };

  const choose = (i: number, label: string, multi: boolean) => {
    setSel((all) => all.map((s, j) => (j !== i ? s : multi ? (s.includes(label) ? s.filter((l) => l !== label) : [...s, label]) : [label])));
    if (!multi) setOther((all) => all.map((o, j) => (j === i ? { ...o, on: false } : o)));
  };
  const toggleOther = (i: number, multi: boolean, force?: boolean) => {
    setOther((all) => all.map((o, j) => (j === i ? { ...o, on: force ?? !o.on } : o)));
    if (!multi) setSel((all) => all.map((s, j) => (j === i ? [] : s)));
  };
  const next = () => {
    if (step < (hasReview ? n : n - 1)) setStep(step + 1);
    else submit();
  };

  // 1-9: pick that option (the last number is Other, which moves into its text box).
  const numberActions = useMemo(() => {
    if (!q || onReview) return [];
    const acts: Array<() => void> = q.options.map((o) => () => choose(step, o.label, q.multiSelect));
    acts.push(() => {
      toggleOther(step, q.multiSelect, true);
      setTimeout(() => group.current?.querySelector<HTMLInputElement>('input')?.focus());
    });
    return acts;
  }, [q, step, onReview]); // eslint-disable-line react-hooks/exhaustive-deps
  useNumberKeys(card, numberActions, open && !onReview);

  const moveFocus = (e: React.KeyboardEvent, dir: 1 | -1) => {
    const items = [...(group.current?.querySelectorAll<HTMLElement>('[data-opt]') ?? [])];
    const at = items.indexOf(e.currentTarget as HTMLElement);
    if (at === -1) return;
    e.preventDefault();
    items[(at + dir + items.length) % items.length].focus();
  };

  const onCardKey = (e: React.KeyboardEvent) => {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement) { // leave the text box first, a second Esc dismisses
      group.current?.querySelector<HTMLElement>('[data-other]')?.focus();
      return;
    }
    cancel();
  };

  const tabKey = (e: React.KeyboardEvent, i: number) => {
    const last = hasReview ? n : n - 1;
    const to = e.key === 'ArrowRight' ? Math.min(i + 1, last) : e.key === 'ArrowLeft' ? Math.max(i - 1, 0) : null;
    if (to === null) return;
    e.preventDefault(); setStep(to);
    setTimeout(() => card.current?.querySelector<HTMLElement>(`#qt-${item.id}-${to}`)?.focus());
  };

  // ── Closed: show the outcome ──────────────────────────────────────────────
  if (!open) {
    const shown = sent && sent.length ? sent : null;
    const cancelled = item.choice === 'cancelled' || (sent !== null && sent.length === 0);
    return (
      <section aria-label="Questions" className="relative overflow-hidden rounded-card border border-border bg-surface px-6 py-4">
        <span className="absolute inset-y-0 left-0 w-1 bg-gold-text" aria-hidden />
        <h2 className="flex items-center gap-2.5 font-display text-[15px] font-semibold">
          <CircleHelp size={17} className="text-gold-text" />
          {item.choice === null && !sent ? 'HieriesCode has questions' : cancelled ? 'Questions skipped' : 'Questions answered'}
        </h2>
        <dl className="mt-2 space-y-1.5 text-[14px]">
          {qs.map((x, i) => (
            <div key={i} className="flex gap-2">
              <dt className="text-muted">{x.header}:</dt>
              <dd className={shown ? 'font-medium' : 'text-muted'}>{shown ? describeAnswer(shown[i]) : item.choice === null ? 'Waiting…' : cancelled ? 'Skipped' : x.question}</dd>
            </div>
          ))}
        </dl>
      </section>
    );
  }

  const radioClass = (on: boolean) => `flex w-full items-start gap-3 rounded-control border px-4 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-gold-text ${on ? 'border-gold-text bg-gold-tint' : 'border-border bg-surface hover:border-gold-text'}`;
  const mark = (on: boolean, multi: boolean) => (
    <span aria-hidden className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center border ${multi ? 'rounded-[5px]' : 'rounded-full'} ${on ? 'border-gold-text bg-gold-text text-surface' : 'border-border'}`}>
      {on && <Check size={12} strokeWidth={3} />}
    </span>
  );

  return (
    <section ref={card} aria-label="Questions" onKeyDown={onCardKey}
      className="relative overflow-hidden rounded-card border border-border bg-surface px-6 py-5 shadow-composer">
      <span className="absolute inset-y-0 left-0 w-1 bg-gold-text" aria-hidden />
      <h2 className="flex items-center gap-2.5 font-display text-[16px] font-semibold">
        <CircleHelp size={18} className="text-gold-text" />HieriesCode has {n === 1 ? 'a question' : `${n} questions`}
      </h2>

      {hasReview && (
        <div role="tablist" aria-label="Questions" className="mt-3 flex flex-wrap gap-1.5">
          {[...qs.map((x) => x.header), 'Review'].map((label, i) => (
            <button key={i} id={`qt-${item.id}-${i}`} type="button" role="tab" aria-selected={step === i} aria-controls={`qp-${item.id}`}
              tabIndex={step === i ? 0 : -1} onClick={() => setStep(i)} onKeyDown={(e) => tabKey(e, i)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-gold-text ${step === i ? 'border-gold-text bg-gold-tint text-gold-text' : 'border-border text-muted hover:text-text'}`}>
              {i < n && answered[i] && <Check size={12} aria-label="answered" />}{label}
            </button>
          ))}
        </div>
      )}

      <div id={`qp-${item.id}`} role={hasReview ? 'tabpanel' : undefined} aria-labelledby={hasReview ? `qt-${item.id}-${step}` : undefined} className="mt-4">
        {onReview ? (
          <div>
            <p className="text-[15px] font-medium">Review your answers</p>
            <ul className="mt-2 divide-y divide-border rounded-control border border-border">
              {qs.map((x, i) => (
                <li key={i} className="flex items-start gap-3 px-4 py-2.5 text-[14px]">
                  <div className="min-w-0 flex-1">
                    <p className="text-muted">{x.question}</p>
                    <p className={answered[i] ? 'font-medium' : 'text-danger'}>{answered[i] ? describeAnswer(answers[i]) : 'No answer yet'}</p>
                  </div>
                  <button type="button" onClick={() => setStep(i)} className="rounded-control px-2 py-1 text-[13px] text-gold-text hover:bg-sidebar">Edit<span className="sr-only"> {x.header}</span></button>
                </li>
              ))}
            </ul>
          </div>
        ) : q && (
          <div>
            <p id={`qq-${item.id}-${step}`} className="text-[15px] font-medium">{q.question}</p>
            <p className="mt-0.5 text-[12.5px] text-muted">{q.multiSelect ? 'Choose all that apply' : 'Choose one'}</p>
            <div ref={group} role={q.multiSelect ? 'group' : 'radiogroup'} aria-labelledby={`qq-${item.id}-${step}`} className="mt-3 flex flex-col gap-2">
              {q.options.map((o, oi) => {
                const on = sel[step].includes(o.label);
                return (
                  <button key={oi} type="button" data-opt role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={on}
                    aria-label={o.label} aria-describedby={o.description ? `qd-${item.id}-${step}-${oi}` : undefined}
                    tabIndex={on || (!sel[step].length && oi === 0) ? 0 : -1}
                    onClick={() => choose(step, o.label, q.multiSelect)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') moveFocus(e, 1);
                      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') moveFocus(e, -1);
                      else if (e.key === 'Enter') { e.preventDefault(); if (!q.multiSelect) choose(step, o.label, false); next(); }
                    }}
                    className={radioClass(on)}>
                    {mark(on, q.multiSelect)}
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14.5px] font-medium">{o.label}</span>
                      {o.description && <span id={`qd-${item.id}-${step}-${oi}`} className="mt-0.5 block text-[13px] text-muted">{o.description}</span>}
                    </span>
                    {oi < 9 && <Kbd>{oi + 1}</Kbd>}
                  </button>
                );
              })}
              <div className={radioClass(other[step].on)}>
                <button type="button" data-opt data-other role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={other[step].on} aria-label="Other"
                  tabIndex={other[step].on ? 0 : -1} onClick={() => toggleOther(step, q.multiSelect)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') moveFocus(e, 1);
                    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') moveFocus(e, -1);
                  }}
                  className="mt-0.5 shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-gold-text">
                  {mark(other[step].on, q.multiSelect)}
                </button>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-medium" aria-hidden>Other</span>
                  <input aria-label="Other answer" value={other[step].text} placeholder="Type your own answer…"
                    onChange={(e) => {
                      const text = e.target.value;
                      setOther((all) => all.map((o, j) => (j === step ? { on: o.on || text.length > 0, text } : o)));
                      if (!q.multiSelect && text) setSel((all) => all.map((s, j) => (j === step ? [] : s)));
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); next(); } }}
                    className="mt-1 w-full rounded-control border border-border bg-bg px-3 py-1.5 text-[14px] outline-none focus:border-gold-text" />
                </span>
                {q.options.length < 9 && <Kbd>{q.options.length + 1}</Kbd>}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" onClick={submit} disabled={!complete || busy}
          className="inline-flex items-center gap-2 rounded-control bg-gold-text px-4 py-2 text-[14px] font-medium text-surface disabled:opacity-50">
          Submit answers
        </button>
        {step > 0 && <button type="button" onClick={() => setStep(step - 1)} className="rounded-control border border-border px-3 py-2 text-[14px] font-medium hover:border-gold-text">Back</button>}
        {step < (hasReview ? n : n - 1) && <button type="button" onClick={next} className="rounded-control border border-border px-3 py-2 text-[14px] font-medium hover:border-gold-text">{hasReview && step === n - 1 ? 'Review' : 'Next'}</button>}
        <button type="button" onClick={cancel} disabled={busy}
          className="ml-auto inline-flex items-center gap-1.5 rounded-control px-3 py-2 text-[14px] text-muted hover:bg-sidebar hover:text-text disabled:opacity-50">
          <X size={14} />Dismiss<Kbd>Esc</Kbd>
        </button>
      </div>
      {!complete && <p className="mt-2 text-[12.5px] text-muted">Answer every question to submit.</p>}
      {err && <p role="alert" className="mt-2 text-[13px] text-danger">{err}</p>}
    </section>
  );
}
