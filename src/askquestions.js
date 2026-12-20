// Terminal side of the ask_user tool: ctx.askQuestions(questions) → { answers } | { cancelled: true }.
//   questions: [{ question, header, multiSelect, options: [{ label, description? }] }]
//   answers:   [{ selected: string[], other: string|null }]   (same order)
// One question at a time: header chip, question, an arrow-key list (descriptions dimmed under each
// option) and an always-present "Other (type your own)" row that opens a typed line. Esc cancels all.
import { c, line, truncate, stripAnsi } from './ui.js';

export const OTHER_LABEL = 'Other (type your own)';

/**
 * select(opts) → index | -1, or with { multi: true } an array of indices | -1 (see select.js / tui.select);
 *   pass undefined when there is no arrow-key menu: numbered input is used instead.
 * ask(prompt) → Promise<string>: a typed line.   print(text): output a line (default: ui.line).
 */
export function createAskQuestions({ select, ask, print = line }) {
  const typed = async (what) => {
    const t = String(await ask(c.accent(`  ${what} ❯ `))).trim();
    return t || null;
  };

  async function askOne(q, n, total) {
    const options = [...(q.options ?? []).map((o) => ({ label: String(o.label), description: o.description })), { label: OTHER_LABEL }];
    const otherIdx = options.length - 1;
    const chip = c.accent(` ${truncate(String(q.header ?? 'Question'), 12)} `);
    const prog = total > 1 ? c.grey(` (${n}/${total})`) : '';
    const head = `${chip}${prog} ${c.bold(String(q.question))}`;
    for (;;) {
      let picked; // indices into options, or null = cancelled
      if (select) {
        print();
        const r = await select({ question: head, options, multi: !!q.multiSelect, initial: 0 });
        picked = q.multiSelect ? (Array.isArray(r) ? r : null) : (r >= 0 ? [r] : null);
      } else {
        print();
        print('  ' + head);
        options.forEach((o, i) => {
          print('  ' + c.accent(String(i + 1).padStart(3) + '.') + ' ' + o.label + (o.description ? c.grey(' — ' + o.description) : ''));
        });
        const raw = String(await ask(c.accent(`  choose ${q.multiSelect ? '1,2,… (comma-separated)' : `1-${options.length}`}, or type your own (Enter to cancel) ❯ `))).trim();
        if (!raw) return null;
        const nums = raw.split(/[\s,]+/).map(Number);
        if (nums.every((x) => Number.isInteger(x) && x >= 1 && x <= options.length)) {
          picked = q.multiSelect ? [...new Set(nums)].map((x) => x - 1) : [nums[0] - 1];
        } else return { selected: [], other: raw };
      }
      if (!picked) return null;
      if (!q.multiSelect && picked.length === 0) continue;
      const selected = picked.filter((i) => i !== otherIdx).map((i) => options[i].label);
      let other = null;
      if (picked.includes(otherIdx)) {
        other = await typed('your answer');
        if (other === null) continue; // nothing typed: ask the same question again
      } else if (!selected.length) continue; // multi-select confirmed with nothing ticked
      return { selected, other };
    }
  }

  return async function askQuestions(questions) {
    const answers = [];
    for (let i = 0; i < questions.length; i++) {
      const a = await askOne(questions[i], i + 1, questions.length);
      if (!a) { print(c.grey('  Cancelled')); return { cancelled: true }; }
      answers.push(a);
    }
    print();
    print(c.grey('  answers ') + answers.map((a, i) => {
      const parts = [...a.selected, ...(a.other ? [`“${a.other}”`] : [])];
      return `${c.light(truncate(stripAnsi(String(questions[i].header ?? i + 1)), 12))}${c.grey(':')} ${c.light(parts.join(', '))}`;
    }).join(c.grey('  ·  ')));
    print();
    return { answers };
  };
}
