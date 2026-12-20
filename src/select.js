// Arrow-key menus, used for permission prompts, plan approval and the pickers.
//   ↑ ↓ (or k j)  move      Enter  pick      1-9  pick that option at once      Esc  cancel (-1)
// Keys are taken from readline while the menu is open (see `capture` in suggest.js), so nothing
// typed ends up in the input line.
import { c, out, cols, truncate, stripAnsi, width, pickRow } from './ui.js';

/**
 * capture(handler | null): route every key to handler(str, key) instead of readline.
 * onInterrupt(): called on Ctrl+C (the menu then resolves to -1).
 * Returns select({ question, options, initial, escHint, hint }) → Promise<index | -1>.
 */
export function createSelect({ capture, onInterrupt }) {
  // options: strings, or { label, description } (the description is dimmed under the label).
  // multi: true → Space ticks options, Enter confirms; resolves to an array of indices (or -1 on cancel).
  return function select({ question, options, initial = 0, escHint = null, multi = false, hint = multi ? '↑↓ move  space toggle  enter confirm  esc cancel' : '↑↓ select  enter confirm  esc cancel' }) {
    return new Promise((resolve) => {
      let sel = Math.max(0, Math.min(options.length - 1, initial));
      const ticked = new Set();
      let drawn = 0;
      const w = cols() - 8;
      const draw = (final = false) => {
        if (drawn) out(`\x1b[${drawn}A\r\x1b[J`);
        const rows = [];
        if (question) rows.push('  ' + truncate(question, cols() - 3));
        // MiMoCode's dialog list: the selected option on a bar of the primary colour.
        options.forEach((o, i) => {
          const o_ = typeof o === 'object' && o ? o : { label: o };
          const lab = String(o_.label);
          const text = width(lab) > w ? truncate(stripAnsi(lab), w) : lab;
          const label = text + (i === escHint ? c.grey(' (esc)') : '');
          const box = multi ? (ticked.has(i) ? '[x] ' : '[ ] ') : '';
          rows.push('  ' + pickRow(`${i === sel ? `${i + 1}.` : c.grey(`${i + 1}.`)} ${box}${label}`, i === sel, cols() - 4));
          if (o_.description) rows.push(c.grey('        ' + truncate(stripAnsi(String(o_.description)), w - 4)));
        });
        if (!final) rows.push(c.grey('    ' + hint));
        out(rows.join('\n') + '\n');
        drawn = rows.length;
      };
      const done = (i) => {
        capture(null);
        sel = i; // Esc / Ctrl+C: nothing stays highlighted
        draw(true);
        out('\x1b[?25h');
        resolve(multi && i >= 0 ? [...ticked].sort((a, b) => a - b) : i);
      };
      out('\x1b[?25l'); // hide the cursor while the menu is open
      draw();
      capture((s, k = {}) => {
        if (k.ctrl && k.name === 'c') { onInterrupt?.(); done(-1); return; }
        if (k.name === 'up' || k.name === 'k' || (k.name === 'tab' && k.shift)) { sel = (sel - 1 + options.length) % options.length; draw(); return; }
        if (k.name === 'down' || k.name === 'j' || k.name === 'tab') { sel = (sel + 1) % options.length; draw(); return; }
        if (multi && (k.name === 'space' || s === ' ')) { ticked.has(sel) ? ticked.delete(sel) : ticked.add(sel); draw(); return; }
        if (k.name === 'return' || k.name === 'enter') { done(sel); return; }
        if (k.name === 'escape') { done(-1); return; }
        const n = Number(s);
        if (Number.isInteger(n) && n >= 1 && n <= options.length) {
          sel = n - 1;
          if (multi) { ticked.has(sel) ? ticked.delete(sel) : ticked.add(sel); draw(); } else done(sel);
        }
      });
    });
  };
}
