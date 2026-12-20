// Full-screen mode, MiMoCode style. Two views:
//   home     the HIERIESCHAT wordmark, the input panel, hints and a tip (src/home.js), until the
//            first message is sent;
//   session  the transcript (everything out() writes, see vt.js), the input panel pinned to the
//            bottom, and a sidebar on the right (title, context, mode and model, changed files,
//            todos) that hides on narrow windows and toggles with Ctrl+B.
// Menus (select) are centred dialogs; questions (ask) use the input panel. cli.js plugs these in
// through its readInput / ask / select hooks, so the agent and the commands don't change.
import { c, bg, RESET, setSink, truncate, width as visible, pickRow, modeColor, modeName, stripAnsi } from '../ui.js';
import { homeScreen } from '../home.js';
import { rankSuggestions, fileSuggestions, slashAt } from '../suggest.js';
import { Transcript } from './vt.js';
import { createKeyParser } from './keys.js';
import { Editor } from './editor.js';

const SIDEBAR_W = 42;
const SIDEBAR_AUTO_MIN = 110; // narrower than this, the sidebar starts hidden
const MAX_EDITOR_ROWS = 6;
const MAX_LIST = 8;

/**
 * opts:
 *   getState(): { mode, model, provider, busy, contextTokens, contextWindow, todos, files, cwd, version, note, tip }
 *   getItems(): slash-command items for the "/" list   · getCwd(): folder for "@" mentions
 *   onInterrupt(): Esc / Ctrl+C while a reply runs      · onExit(): Ctrl+C twice on an empty input
 *   onShiftTab(): cycle the mode                        · onDoubleEscape(): text to send for Esc Esc on an empty input, or null
 *   onPaste(text): text to insert for a paste (a chip), or null for the text itself
 *   onClipboard(): Promise of text to insert for Alt+V (an image chip), or null
 */
export function createTui(opts) {
  const out = (s) => process.stdout.write(s);
  const transcript = new Transcript(80);
  const editor = new Editor();
  const parser = createKeyParser(onEvent);

  const st = {
    view: 'home',
    sidebar: null,       // null: automatic (by width); true/false: toggled with Ctrl+B
    scroll: 0,           // transcript lines scrolled up from the bottom
    title: '',
    queue: [],           // messages typed while a reply runs
    input: null,         // { resolve } while readInput / ask waits
    asking: null,        // { question } while ask() waits
    dialog: null,        // { question, options, sel, escHint, resolve }
    list: null,          // { kind: 'slash' | 'file', items, sel, mention }
    dismissed: null,     // the text a list was closed on (it stays closed until the text changes)
    lastCtrlC: 0,
    lastEsc: 0,
    notice: '',
    frame: [],
    timer: null,
    started: false,
    fromHome: false,     // the last message was sent from the home screen
  };

  const size = () => ({ cols: process.stdout.columns || 100, rows: process.stdout.rows || 30 });
  const sidebarShown = () => {
    const { cols } = size();
    return st.view === 'session' && cols >= 80 && (st.sidebar ?? cols >= SIDEBAR_AUTO_MIN);
  };
  const mainWidth = () => size().cols - (sidebarShown() ? SIDEBAR_W : 0);
  const paneWidth = () => Math.max(20, mainWidth() - 4);

  // ── Drawing ───────────────────────────────────────────────────────────────
  const schedule = () => { if (!st.timer && st.started) st.timer = setTimeout(draw, 16); };

  /** Write styled text into the frame canvas at (row, col). */
  const put = (canvas, row, col, s) => { canvas.row = row; canvas.col = col; canvas.write(RESET + s + RESET); };
  const fill = (canvas, row, col, w, back) => put(canvas, row, col, back + ' '.repeat(Math.max(0, w)));

  /** The rows of the input panel (without the bar), for a panel `inner` columns wide. */
  function panelRows(inner) {
    const state = opts.getState();
    const lay = editor.layout(Math.max(1, inner));
    const n = Math.min(MAX_EDITOR_ROWS, lay.rows.length);
    const first = Math.max(0, Math.min(lay.cursorRow - n + 1, lay.rows.length - n));
    const rows = [];
    if (st.asking) rows.push(c.warn(truncate(stripAnsi(st.asking.question).trim(), inner)));
    const placeholder = st.asking ? 'Type your answer (Enter to send)' : state.busy ? 'Type to queue a message… (esc to interrupt)' : 'Type your message... (type / for commands)';
    const shown = editor.text ? lay.rows.slice(first, first + n).map((r) => c.light(r)) : [c.grey(truncate(placeholder, inner))];
    const textAt = rows.length;
    rows.push(...shown);
    rows.push('');
    rows.push(modeColor(state.mode)(modeName(state.mode)) + c.grey(' · ') + c.bold(c.light(truncate(state.model ?? '', Math.max(8, inner - 30))))
      + (state.provider ? ' ' + c.grey(state.provider) : '') + (state.contextTokens ? c.grey(' · ' + contextText(state)) : ''));
    return { rows, cursor: { row: textAt + (lay.cursorRow - first), col: Math.min(inner - 1, lay.cursorCol) } };
  }

  const contextText = (s) => {
    const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
    return s.contextWindow ? `${k(s.contextTokens)} (${Math.round((s.contextTokens / s.contextWindow) * 100)}%)` : `${k(s.contextTokens)} tokens`;
  };

  /** Draw the input panel with its top-left at (row, col), `w` wide. Returns the cursor position. */
  function drawPanel(canvas, row, col, w) {
    const state = opts.getState();
    const back = bg('element');
    const inner = w - 4;
    const { rows, cursor } = panelRows(inner);
    const all = ['', ...rows, ''];
    all.forEach((r, i) => {
      fill(canvas, row + i, col, w, back);
      put(canvas, row + i, col, back + modeColor(state.mode)('┃') + back + '   ' + r.split(RESET).join(RESET + back));
    });
    return { height: all.length, cursor: { row: row + 1 + cursor.row, col: col + 4 + cursor.col } };
  }

  /** The "/" or "@" list, drawn upwards from `bottom`. */
  function drawList(canvas, bottom, col, w) {
    const l = st.list;
    if (!l?.items.length) return;
    const start = Math.min(Math.max(0, l.sel - MAX_LIST + 1), Math.max(0, l.items.length - MAX_LIST));
    const view = l.items.slice(start, start + MAX_LIST);
    const back = bg('element');
    const rows = view.map((it, k) => {
      const sel = start + k === l.sel;
      const text = l.kind === 'file'
        ? c.light('@' + it.name) + (it.dir ? c.grey('  folder') : '')
        : c.light('/' + it.name) + (it.args ? c.grey(' ' + it.args) : '') + '  ' + c.grey(truncate(it.desc || '', Math.max(10, w - 34)));
      return pickRow(text, sel, w - 2);
    });
    const inserts = l.kind === 'file' || l.kind === 'inline';
    rows.push(c.grey(`  ↑↓ select · tab ${inserts ? 'insert' : 'complete'} · enter ${inserts ? 'insert' : 'run'} · esc close`));
    const top = bottom - rows.length;
    rows.forEach((r, i) => { fill(canvas, top + i, col, w, back); put(canvas, top + i, col + 1, back + r.split(RESET).join(RESET + back)); });
  }

  function drawSidebar(canvas, x, rows) {
    const s = opts.getState();
    const back = bg('panel');
    for (let y = 0; y < rows; y++) fill(canvas, y, x, SIDEBAR_W, back);
    const w = SIDEBAR_W - 4;
    const lines = [];
    const title = st.title || 'New session';
    const words = title.split(/\s+/);
    let cur = '';
    const titleRows = [];
    for (const word of words) {
      if ((cur + ' ' + word).trim().length > w) { titleRows.push(cur); cur = word; } else cur = (cur + ' ' + word).trim();
      if (titleRows.length === 2) break;
    }
    if (cur && titleRows.length < 2) titleRows.push(cur);
    for (const t of titleRows) lines.push(c.bold(c.light(truncate(t, w))));
    lines.push('');
    lines.push(c.bold(c.light('Context')));
    lines.push(c.grey(s.contextTokens ? `${s.contextTokens.toLocaleString()} tokens` : 'nothing sent yet'));
    if (s.contextWindow && s.contextTokens) lines.push(c.grey(`${Math.round((s.contextTokens / s.contextWindow) * 100)}% used of ${Math.round(s.contextWindow / 1000)}k`));
    lines.push('');
    lines.push(c.bold(c.light('Mode')));
    lines.push(modeColor(s.mode)(modeName(s.mode)) + c.grey(' · ') + c.light(truncate(s.model ?? '', w - modeName(s.mode).length - 3)));
    if (s.provider) lines.push(c.grey(truncate(s.provider, w)));
    if (s.files?.length) {
      lines.push('');
      lines.push(c.bold(c.light('Modified Files')));
      for (const f of s.files.slice(0, 8)) lines.push(c.grey(truncate(f, w)));
      if (s.files.length > 8) lines.push(c.grey(`+${s.files.length - 8} more`));
    }
    if (s.todos?.length) {
      lines.push('');
      lines.push(c.bold(c.light('Todo')));
      for (const t of s.todos.slice(0, 12)) {
        const mark = t.status === 'completed' ? c.green('[✓]') : t.status === 'in_progress' ? c.accent('[•]') : c.grey('[ ]');
        const text = truncate(String(t.content ?? ''), w - 4);
        lines.push(mark + ' ' + (t.status === 'completed' ? c.grey(text) : t.status === 'in_progress' ? c.light(text) : c.grey(text)));
      }
    }
    lines.forEach((l, i) => { if (i + 1 < rows - 3) put(canvas, i + 1, x + 2, back + l.split(RESET).join(RESET + back)); });
    put(canvas, rows - 3, x + 2, back + c.grey(truncate(s.cwd ?? '', w)));
    put(canvas, rows - 2, x + 2, back + c.accent('●') + back + ' ' + c.bold(c.light('HieriesChat')) + back + c.grey(` v${s.version ?? ''}`) + back + ' '.repeat(Math.max(1, w - 15 - String(s.version ?? '').length - 9)) + c.grey('ctrl+b hide'));
  }

  function drawDialog(canvas) {
    const d = st.dialog;
    if (!d) return;
    const { cols, rows } = size();
    const w = Math.min(78, cols - 6);
    const back = bg('element');
    const inner = w - 4;
    const body = [];
    const q = stripAnsi(String(d.question ?? '')).trim();
    body.push(c.bold(c.light(truncate(q || 'Choose', inner - 4))) + ' '.repeat(Math.max(1, inner - Math.min(q.length || 6, inner - 4) - 3)) + c.grey('esc'));
    body.push('');
    d.options.forEach((o, i) => {
      const o_ = typeof o === 'object' && o ? o : { label: o };
      const label = truncate(stripAnsi(String(o_.label)), inner - 10) + (i === d.escHint ? ' (esc)' : '');
      const box = d.multi ? (d.ticked.has(i) ? '[x] ' : '[ ] ') : '';
      body.push(pickRow(`${i + 1}. ${box}${label}`, i === d.sel, inner));
      if (o_.description) body.push(c.grey('       ' + truncate(stripAnsi(String(o_.description)), inner - 8)));
    });
    body.push('');
    body.push(c.grey(d.multi ? '↑↓ move  space toggle  enter confirm  esc cancel' : '↑↓ select  enter confirm  esc cancel'));
    const h = body.length + 2;
    const top = Math.max(0, Math.floor((rows - h) / 2) - 2);
    const left = Math.max(0, Math.floor((mainWidth() - w) / 2));
    for (let i = 0; i < h; i++) fill(canvas, top + i, left, w, back);
    body.forEach((r, i) => put(canvas, top + 1 + i, left + 2, back + r.split(RESET).join(RESET + back)));
  }

  function draw() {
    st.timer = null;
    if (!st.started) return;
    const { cols, rows } = size();
    const canvas = new Transcript(cols);
    canvas.clip = true;
    for (let y = 0; y < rows; y++) canvas.line(y);
    let cursor = null;
    const state = opts.getState();

    if (st.view === 'home') {
      const home = homeScreen({
        cols, rows, mode: state.mode, model: state.model, provider: state.provider, version: state.version,
        cwd: state.cwd, tip: st.notice || state.note || state.tip, company: 'HieriesTechCompany', text: '',
      });
      home.lines.forEach((l, y) => put(canvas, y, 0, l));
      // Put the editor's real text into the panel's input row.
      const back = bg('element');
      const lay = editor.layout(home.input.width);
      if (editor.text || st.asking) {
        const row = st.asking ? c.warn(truncate(stripAnsi(st.asking.question).trim(), home.input.width)) : '';
        fill(canvas, home.input.row, home.input.col, home.input.width, back);
        const text = lay.rows[lay.cursorRow] ?? '';
        put(canvas, home.input.row, home.input.col, back + (row || c.light(text)));
      }
      cursor = { row: home.input.row, col: home.input.col + Math.min(home.input.width - 1, lay.cursorCol) };
      if (st.list) drawList(canvas, home.input.row - 1, home.input.col - 4, home.input.width + 4);
    } else {
      const mw = mainWidth();
      const pw = mw - 4;
      // Bottom up: hint row, input panel, list / queue, then the transcript fills the rest.
      const hintRow = rows - 1;
      const pr = panelRows(pw - 4);
      const panelH = pr.rows.length + 2;
      const panelTop = hintRow - panelH;
      const panel = drawPanel(canvas, panelTop, 2, pw);
      cursor = panel.cursor;
      const left = st.notice ? c.warn(st.notice) : state.note ? c.grey(truncate(state.note, pw - 30))
        : state.busy ? c.light('esc') + ' ' + c.grey('interrupt') + (st.queue.length ? c.grey(` · ${st.queue.length} queued`) : '')
        : c.light('shift+tab') + ' ' + c.grey('switch mode');
      const right = c.light('@') + ' ' + c.grey('attach file') + '   ' + c.light('/') + ' ' + c.grey('commands') + '   ' + c.light('ctrl+b') + ' ' + c.grey('sidebar');
      put(canvas, hintRow, 2, left + ' '.repeat(Math.max(2, pw - visible(left) - visible(right))) + right);

      // Queued messages sit just above the panel.
      let above = panelTop;
      for (const q of st.queue.slice(-3).reverse()) {
        above--;
        put(canvas, above, 2, c.grey('⧗ ') + c.light(truncate(q.split('\n')[0], pw - 12)) + c.grey('  queued'));
      }
      const tH = Math.max(1, above - 1); // one blank row over the panel
      // The transcript: the last lines that fit, unless scrolled up.
      let total = transcript.length;
      while (total > 0 && !transcript.lines[total - 1].length && total - 1 > transcript.row) total--;
      const shownRows = tH - 1; // the first row is a margin
      const maxScroll = Math.max(0, total - shownRows);
      st.scroll = Math.min(st.scroll, maxScroll);
      const first = Math.max(0, total - shownRows - st.scroll);
      for (let i = 0; i < tH - 1 && first + i < total; i++) put(canvas, i + 1, 2, transcript.render(first + i, pw));
      if (st.scroll) {
        const tag = c.grey(` ↓ ${st.scroll} more line${st.scroll === 1 ? '' : 's'} · pgdn `);
        put(canvas, tH - 1, Math.max(2, mw - 2 - visible(tag)), bg('element') + tag);
      }
      if (st.list) drawList(canvas, panelTop, 2, pw);
      if (sidebarShown()) drawSidebar(canvas, mw, rows);
    }
    if (st.dialog) { drawDialog(canvas); cursor = null; }

    // Write the rows that changed since the last frame.
    let s = '\x1b[?25l';
    for (let y = 0; y < rows; y++) {
      const row = canvas.render(y, cols);
      if (st.frame[y] !== row) { s += `\x1b[${y + 1};1H` + row; st.frame[y] = row; }
    }
    st.frame.length = rows;
    if (cursor && (st.input || st.asking)) s += `\x1b[${cursor.row + 1};${cursor.col + 1}H\x1b[?25h`;
    out(s);
  }

  // ── Lists ("/" commands, "@" files) ───────────────────────────────────────
  function updateList() {
    const t = editor.text;
    if (t === st.dismissed) { st.list = null; return; }
    st.dismissed = null;
    const before = t.slice(0, editor.cursor);
    const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (mention && !st.asking) {
      let items = [];
      try { items = fileSuggestions(opts.getCwd?.() ?? process.cwd(), mention[1]); } catch { /* unreadable */ }
      st.list = items.length ? { kind: 'file', items, sel: 0, mention: mention[1] } : null;
      return;
    }
    if (!st.asking && t.startsWith('/') && !/\s/.test(t)) {
      const items = rankSuggestions(opts.getItems?.() ?? [], t.slice(1));
      st.list = items.length ? { kind: 'slash', items, sel: 0 } : null;
      return;
    }
    // "/" later in the message (after a space or on a new line): skills and custom commands,
    // inserted where you are typing, so you can name a skill in the middle of a request.
    const q = st.asking ? null : slashAt(t, editor.cursor);
    if (q !== null) {
      const items = rankSuggestions((opts.getItems?.() ?? []).filter((it) => it.kind && it.kind !== 'builtin'), q);
      st.list = items.length ? { kind: 'inline', items, sel: 0, mention: q } : null;
      return;
    }
    st.list = null;
  }

  /** Tab / Enter on a list. Returns 'submit' when the chosen command should run now. */
  function pickFromList(enter) {
    const l = st.list;
    const it = l.items[l.sel];
    st.list = null;
    if (l.kind === 'file') {
      const at = editor.cursor;
      const start = at - l.mention.length;
      editor.text = editor.text.slice(0, start) + it.name + editor.text.slice(at);
      editor.cursor = start + it.name.length;
      if (it.dir) updateList(); // a folder opens it, so you can keep going down
      return null;
    }
    if (l.kind === 'inline') { // Tab and Enter both put "/name " in place; Enter doesn't send yet
      const at = editor.cursor;
      const start = at - l.mention.length;
      editor.text = editor.text.slice(0, start) + it.name + ' ' + editor.text.slice(at);
      editor.cursor = start + it.name.length + 1;
      return null;
    }
    editor.set('/' + it.name + (enter && !it.args ? '' : ' '));
    return enter ? 'submit' : null;
  }

  // ── Input events ──────────────────────────────────────────────────────────
  function submit() {
    const text = editor.text;
    editor.remember(text);
    editor.clear();
    st.list = null;
    if (st.asking) { const a = st.asking; st.asking = null; a.resolve(text); schedule(); return; }
    if (st.input) {
      const i = st.input;
      st.input = null;
      if (text.trim()) {
        if (!st.title && !text.trim().startsWith('/')) st.title = text.trim().split('\n')[0].slice(0, 120);
        st.fromHome = st.view === 'home';
        if (st.view === 'home') { st.view = 'session'; transcript.setWidth(paneWidth()); st.frame = []; }
      }
      st.scroll = 0;
      i.resolve(text);
      schedule();
      return;
    }
    if (text.trim() && opts.getState().busy) { st.queue.push(text); schedule(); }
  }

  function dialogKey(k) {
    const d = st.dialog;
    const n = d.options.length;
    if (k.ctrl && k.name === 'c') { opts.onInterrupt?.(); return closeDialog(-1); }
    if (k.name === 'escape') return closeDialog(-1);
    if (k.name === 'up' || k.name === 'k' || (k.name === 'tab' && k.shift)) d.sel = (d.sel - 1 + n) % n;
    else if (k.name === 'down' || k.name === 'j' || k.name === 'tab') d.sel = (d.sel + 1) % n;
    else if (d.multi && (k.name === 'space' || k.ch === ' ')) { d.ticked.has(d.sel) ? d.ticked.delete(d.sel) : d.ticked.add(d.sel); }
    else if (k.name === 'return' || k.name === 'enter') return closeDialog(d.sel);
    else if (k.ch && /^[1-9]$/.test(k.ch) && Number(k.ch) <= n) {
      if (d.multi) { const j = Number(k.ch) - 1; d.ticked.has(j) ? d.ticked.delete(j) : d.ticked.add(j); } else return closeDialog(Number(k.ch) - 1);
    }
    schedule();
  }

  function closeDialog(i) {
    const d = st.dialog;
    st.dialog = null;
    // Leave a record of the answer in the transcript.
    const lab = (o) => stripAnsi(String(typeof o === 'object' && o ? o.label : o));
    const picked = d.multi && i >= 0 ? [...d.ticked].sort((a, b) => a - b) : null;
    if (d.multi && i < 0) transcript.write(`  ${c.grey('→ cancelled')}\n`);
    else if (picked) transcript.write(`  ${c.grey('→')} ${c.light(picked.map((j) => lab(d.options[j])).join(', ') || '(none)')}\n`);
    else if (i >= 0) transcript.write(`  ${c.grey('→')} ${c.light(lab(d.options[i]))}\n`);
    else transcript.write(`  ${c.grey('→ cancelled')}\n`);
    st.frame = [];
    schedule();
    d.resolve(picked ?? i);
  }

  async function onEvent(e) {
    if (e.type === 'wheel') {
      if (st.view === 'session') { st.scroll = Math.max(0, st.scroll - e.dir * 3); schedule(); }
      return;
    }
    if (st.dialog) { if (e.type === 'key') dialogKey(e); return; }
    if (e.type === 'paste') {
      const chip = opts.onPaste?.(e.text);
      editor.insert(chip ?? e.text);
      updateList();
      schedule();
      return;
    }
    const k = e;
    const state = opts.getState();
    if (k.ctrl && k.name === 'c') {
      if (state.busy && !st.asking) { opts.onInterrupt?.(); return; }
      if (st.asking) { const a = st.asking; st.asking = null; a.reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })); schedule(); return; }
      if (editor.text) { editor.clear(); st.list = null; schedule(); return; }
      if (Date.now() - st.lastCtrlC < 2000) return opts.onExit?.();
      st.lastCtrlC = Date.now();
      flash('Press Ctrl+C again to exit');
      return;
    }
    if (k.ctrl && k.name === 'b') { st.sidebar = !sidebarShown(); transcript.setWidth(paneWidth()); st.frame = []; schedule(); return; }
    if (k.name === 'pageup' || k.name === 'pagedown') {
      const step = Math.max(1, size().rows - 12);
      st.scroll = Math.max(0, st.scroll + (k.name === 'pageup' ? step : -step));
      schedule();
      return;
    }
    if (k.name === 'tab' && k.shift && !st.list) { opts.onShiftTab?.(); schedule(); return; }
    if (k.meta && k.name === 'v') {
      const chip = await opts.onClipboard?.();
      if (chip) editor.insert(chip);
      schedule();
      return;
    }
    if (st.list) {
      const n = st.list.items.length;
      if (k.name === 'up') { st.list.sel = (st.list.sel - 1 + n) % n; schedule(); return; }
      if (k.name === 'down') { st.list.sel = (st.list.sel + 1) % n; schedule(); return; }
      if (k.name === 'tab' && !k.shift) { pickFromList(false); schedule(); return; }
      if (k.name === 'return' && !k.shift && !k.meta) { if (pickFromList(true) === 'submit') submit(); schedule(); return; }
      if (k.name === 'escape') { st.dismissed = editor.text; st.list = null; schedule(); return; }
    }
    if (k.name === 'escape') {
      if (state.busy && !st.asking) { opts.onInterrupt?.(); return; }
      if (!editor.text && st.input && Date.now() - st.lastEsc < 600) {
        const t = opts.onDoubleEscape?.();
        if (t) { editor.set(t); submit(); }
        st.lastEsc = 0;
        return;
      }
      st.lastEsc = Date.now();
      return;
    }
    const r = editor.key(k);
    if (r === 'submit') return submit();
    if (r) { updateList(); schedule(); }
  }

  /** A short message in the hint row (and the tip line on the home screen) for two seconds. */
  function flash(text) {
    st.notice = text;
    schedule();
    setTimeout(() => { if (st.notice === text) { st.notice = ''; schedule(); } }, 2000).unref?.();
  }

  // ── Public ────────────────────────────────────────────────────────────────
  const onResize = () => { transcript.setWidth(paneWidth()); st.frame = []; out('\x1b[2J'); draw(); };
  const onData = (d) => parser.feed(d);
  const restore = () => {
    if (!st.started) return;
    st.started = false;
    setSink(null);
    process.stdout.off('resize', onResize);
    process.stdin.off('data', onData);
    try { process.stdin.setRawMode?.(false); } catch { /* not a TTY */ }
    process.stdin.pause();
    out('\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[>4m\x1b[0m\x1b[?25h\x1b[?1049l');
  };

  return {
    transcript,
    get queue() { return st.queue; },
    start() {
      st.started = true;
      transcript.setWidth(paneWidth());
      setSink((s) => { transcript.write(s); schedule(); }, paneWidth);
      // Alternate screen, mouse wheel reports, bracketed paste, Shift+Enter as its own key.
      out('\x1b[?1049h\x1b[2J\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b[>4;1m');
      process.stdin.setRawMode?.(true);
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', onData);
      process.stdin.resume();
      process.stdout.on('resize', onResize);
      process.on('exit', restore);
      draw();
    },
    stop: restore,
    /** Move to the session view (e.g. after /resume printed a conversation). */
    showSession() { if (st.view !== 'session') { st.view = 'session'; transcript.setWidth(paneWidth()); st.frame = []; schedule(); } },
    setTitle(t) { st.title = t; schedule(); },
    /** Empty the chat pane and the title for a new conversation (/clear). The view stays where it
     *  was: the session view stays open, and /clear typed on the home screen stays home. */
    clearSession() {
      if (st.fromHome) st.view = 'home';
      transcript.lines = [[]];
      transcript.row = 0;
      transcript.col = 0;
      st.title = '';
      st.scroll = 0;
      st.list = null;
      st.frame = [];
      flash('Conversation cleared');
    },
    /** Back to the home screen (/home). clear: also empty the transcript and title. */
    goHome({ clear = false } = {}) {
      if (clear) {
        transcript.lines = [[]];
        transcript.row = 0;
        transcript.col = 0;
        st.title = '';
      }
      st.view = 'home';
      st.scroll = 0;
      st.list = null;
      st.frame = [];
      schedule();
    },
    redraw: schedule,
    /** Wait for the next message (initial: text put back into the editor). */
    readInput(initial = '') {
      if (initial) editor.set(initial);
      return new Promise((resolve) => { st.input = { resolve }; schedule(); });
    },
    /** A question in the input panel; resolves to the typed line, rejects when signal aborts. */
    ask(question, { signal } = {}) {
      const draft = editor.text;
      editor.clear();
      return new Promise((resolve, reject) => {
        const done = (fn) => (v) => { signal?.removeEventListener?.('abort', onAbort); editor.set(draft); fn(v); };
        const onAbort = () => { if (st.asking) { st.asking = null; schedule(); done(reject)(Object.assign(new Error('Aborted'), { name: 'AbortError' })); } };
        signal?.addEventListener?.('abort', onAbort, { once: true });
        st.asking = { question, resolve: done(resolve), reject: done(reject) };
        schedule();
      });
    },
    /** A centred menu; resolves to the chosen index or -1. */
    select({ question, options, initial = 0, escHint = null, multi = false }) {
      return new Promise((resolve) => {
        st.dialog = { question, options, sel: Math.max(0, Math.min(options.length - 1, initial)), escHint, multi, ticked: new Set(), resolve };
        schedule();
      });
    },
  };
}
