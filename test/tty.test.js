// Drives the interactive pieces (footer, Shift+Tab, "/" suggestions, arrow-key menus) through a fake
// terminal: keys go in as the escape sequences a real terminal sends, and the test reads what was drawn.
// The fake terminal takes over stdout, which the test runner also uses, so the scenarios run in a
// child process (this same file with HCHAT_TTY_DRIVER=1) that reports "ok <name>" or "fail <name>: why".
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import readline from 'node:readline/promises'; // the same Interface cli.js uses
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DRIVER = process.env.HCHAT_TTY_DRIVER === '1';
const scenarios = [];
const test = (name, fn) => scenarios.push({ name, fn });

if (!DRIVER) {
  nodeTest('interactive terminal scenarios (fake TTY)', () => {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, HCHAT_TTY_DRIVER: '1' }, encoding: 'utf8', timeout: 30_000 });
    const report = (r.stdout || '').trim().split('\n').filter((l) => /^(ok|fail) /.test(l));
    assert.ok(report.length >= 3, `driver produced no report:\n${r.stdout}\n${r.stderr}`);
    const failed = report.filter((l) => l.startsWith('fail '));
    assert.deepEqual(failed, [], failed.join('\n'));
  });
}

process.env.NO_COLOR = '1';
if (DRIVER) {
  process.stdout.isTTY = true; // suggest.js only draws on a terminal
  process.stdout.columns = 100;
}

const { attachSuggestions } = await import('../src/suggest.js');
const { createSelect } = await import('../src/select.js');
const { promptFooter } = await import('../src/ui.js');
const { nextMode } = await import('../src/permissions.js');
const { createTypeahead } = await import('../src/typeahead.js');
const { setLive, out } = await import('../src/ui.js');

const KEYS = { shiftEnter: '\x1b[13;2u', xtermShiftEnter: '\x1b[27;2;13~', ctrlJ: '\n', backspace: '\x7f', esc: '\x1b', up: '\x1b[A', down: '\x1b[B', enter: '\r', shiftTab: '\x1b[Z', tab: '\t', ctrlC: '\x03' };
const tick = () => new Promise((r) => setTimeout(r, 20));

/** A readline on a fake TTY, with suggestions attached, and everything drawn collected in `screen.text`. */
function terminal({ cwd, ...extra } = {}) {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => {};
  const screen = { text: '' };
  const output = new Writable({ write(chunk, _enc, cb) { screen.text += chunk; cb(); } });
  Object.assign(output, { isTTY: true, columns: 100, rows: 30 });
  const realWrite = process.stdout.write;
  process.stdout.write = (s) => { screen.text += s; return true; };
  const rl = readline.createInterface({ input, output, terminal: true });
  const state = { mode: 'auto', atPrompt: false };
  const ui = attachSuggestions(rl, {
    getItems: () => [{ name: 'plan', args: '[task|off]', desc: 'plan mode' }, { name: 'help', desc: 'all commands' }, { name: 'mode', desc: 'permission mode' },
      { name: 'frontend-design', args: '<task>', desc: 'design pages', kind: 'skill' }],
    isActive: () => state.atPrompt,
    onShiftTab: () => { state.mode = nextMode(state.mode); },
    footer: () => promptFooter({ mode: state.mode, model: 'test-model', provider: 'Test', context: '1k/1M context' }),
    ...(cwd ? { getCwd: () => cwd } : {}),
    ...extra,
  });
  const press = async (...keys) => { for (const k of keys) { input.write(KEYS[k] ?? k); await tick(); } };
  const close = () => { rl.close(); process.stdout.write = realWrite; };
  return { rl, ui, state, screen, press, close };
}

test('tty: the footer shows under the prompt and Shift+Tab cycles the mode in it', async () => {
  const t = terminal();
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    t.ui.refresh();
    assert.match(t.screen.text, /┃ Auto  test-model  Test/);
    assert.match(t.screen.text, /shift\+tab mode/);
    assert.match(t.screen.text, /1k\/1M context/);
    t.screen.text = '';
    await t.press('shiftTab');
    assert.equal(t.state.mode, 'manual');
    assert.match(t.screen.text, /┃ Manual  test-model/);
    await t.press('shiftTab');
    assert.equal(t.state.mode, 'plan');
    assert.match(t.screen.text, /┃ Plan  test-model/);
    await t.press('shiftTab');
    assert.equal(t.state.mode, 'auto');
    await t.press('h', 'i');
    assert.match(t.screen.text, /┃ Auto  test-model/); // still there while typing
    await t.press('enter');
    assert.equal(await answer, 'hi');
  } finally { t.close(); }
});

test('tty: typing "/" opens suggestions; Enter runs the highlighted command', async () => {
  const t = terminal();
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    t.ui.refresh();
    t.screen.text = '';
    await t.press('/', 'p', 'l');
    assert.match(t.screen.text, /❯ \/plan/);
    assert.match(t.screen.text, /Enter run/);
    await t.press('enter');
    // /plan takes an optional argument, so Enter runs it straight away.
    assert.equal(await answer, '/plan');
  } finally { t.close(); }
});

test('tty: arrow-key menu picks with ↓ + Enter or a number, and keeps keys out of the input line', async () => {
  const t = terminal();
  const select = createSelect({ capture: t.ui.capture, onInterrupt: () => {} });
  try {
    let p = select({ question: 'Would you like to proceed?', options: ['Yes, and auto-accept edits', 'Yes, and manually approve edits', 'No, keep planning'], escHint: 2 });
    assert.match(t.screen.text, /❯ 1\. Yes, and auto-accept edits/);
    await t.press('down');
    assert.match(t.screen.text, /❯ 2\. Yes, and manually approve edits/);
    await t.press('enter');
    assert.equal(await p, 1);

    p = select({ options: ['a', 'b', 'c'] });
    await t.press('3');
    assert.equal(await p, 2);

    p = select({ options: ['a', 'b'] });
    await t.press('up', 'up', 'up', 'enter'); // wraps around
    assert.equal(await p, 1);

    let stopped = 0;
    const s2 = createSelect({ capture: t.ui.capture, onInterrupt: () => { stopped++; } });
    p = s2({ options: ['a', 'b'] });
    await t.press('ctrlC');
    assert.equal(await p, -1);
    assert.equal(stopped, 1);

    assert.equal(t.rl.line, ''); // nothing typed into a menu reached readline
  } finally { t.close(); }
});

test('tty: ask_user questions — single, multi, Other, cancel (arrow-key menu)', async () => {
  const { createAskQuestions } = await import('../src/askquestions.js');
  const t = terminal();
  const select = createSelect({ capture: t.ui.capture, onInterrupt: () => {} });
  const typedLines = [];
  const ask = async () => typedLines.shift() ?? '';
  const aq = createAskQuestions({ select, ask });
  const qs = [
    { header: 'Library', question: 'Which library?', multiSelect: false, options: [{ label: 'axios', description: 'popular' }, { label: 'fetch' }] },
    { header: 'Features', question: 'Which features?', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }, { label: 'c' }] },
  ];
  try {
    let p = aq(qs);
    assert.match(t.screen.text, /Library .*\(1\/2\).*Which library\?/);
    assert.match(t.screen.text, /popular/); // description shown
    assert.match(t.screen.text, /Other \(type your own\)/);
    await t.press('down', 'enter'); // fetch
    assert.match(t.screen.text, /\(2\/2\).*Which features\?/);
    await t.press(' ', 'down', 'down', ' ', 'enter'); // a + c
    assert.deepEqual(await p, { answers: [{ selected: ['fetch'], other: null }, { selected: ['a', 'c'], other: null }] });
    assert.match(t.screen.text, /answers .*Library: fetch/);

    // Other on a single-select, and Other ticked alongside an option on a multi-select.
    typedLines.push('mine', 'custom');
    p = aq(qs);
    await t.press('up', 'enter'); // wraps to Other
    await t.press(' ', 'down', 'down', 'down', ' ', 'enter'); // a + Other
    assert.deepEqual(await p, { answers: [{ selected: [], other: 'mine' }, { selected: ['a'], other: 'custom' }] });

    // Esc cancels everything.
    p = aq(qs);
    await t.press('esc');
    assert.deepEqual(await p, { cancelled: true });
    p = aq(qs);
    await t.press('enter', 'esc');
    assert.deepEqual(await p, { cancelled: true });
  } finally { t.close(); }
});

test('tty: ask_user falls back to numbered input without an arrow-key menu', async () => {
  const { createAskQuestions } = await import('../src/askquestions.js');
  const replies = ['2', '1, 3', 'something else'];
  const aq = createAskQuestions({ select: undefined, ask: async () => replies.shift() ?? '' });
  const r = await aq([
    { header: 'One', question: 'q1', multiSelect: false, options: [{ label: 'x' }, { label: 'y' }] },
    { header: 'Two', question: 'q2', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }, { label: 'c' }] },
    { header: 'Three', question: 'q3', multiSelect: false, options: [{ label: 'p' }] },
  ]);
  assert.deepEqual(r, { answers: [{ selected: ['y'], other: null }, { selected: ['a', 'c'], other: null }, { selected: [], other: 'something else' }] });
  const c2 = await createAskQuestions({ select: undefined, ask: async () => '' })([{ header: 'h', question: 'q', multiSelect: false, options: [{ label: 'x' }] }]);
  assert.deepEqual(c2, { cancelled: true });
});

/** A small project folder for the "@" scenarios. */
async function project() {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchat-at-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# hi');
  fs.writeFileSync(path.join(dir, 'src', 'api.js'), '');
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), '');
  return dir;
}

test('tty: typing "@" lists the folder\'s files and folders; Enter inserts the file', async () => {
  const t = terminal({ cwd: await project() });
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    t.ui.refresh();
    await t.press('l', 'o', 'o', 'k', ' ', 'a', 't', ' ', '@');
    assert.match(t.screen.text, /❯ @src\/ +folder/); // folders first, highlighted
    assert.match(t.screen.text, /@README\.md/);
    assert.doesNotMatch(t.screen.text, /@\.git/);
    assert.match(t.screen.text, /Tab\/Enter insert/);
    await t.press('down', 'enter');
    assert.equal(t.rl.line, 'look at @README.md ');
    await t.press('enter'); // the list is closed, so Enter now sends the line
    assert.equal(await answer, 'look at @README.md '); // the space after a mention stays; cli.js trims input
  } finally { t.close(); }
});

test('tty: picking a folder after "@" opens it; typing narrows; Esc closes the list', async () => {
  const t = terminal({ cwd: await project() });
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    t.ui.refresh();
    await t.press('@', 'tab');
    assert.equal(t.rl.line, '@src/');
    await t.press('a', 'p');
    t.screen.text = '';
    await t.press('p');
    assert.match(t.screen.text, /❯ @src\/app\.js/);
    assert.doesNotMatch(t.screen.text, /@src\/api\.js/);
    await t.press('tab');
    assert.equal(t.rl.line, '@src/app.js ');
    await t.press('@', 'esc');
    await new Promise((r) => setTimeout(r, 600)); // readline waits this long to tell a lone Esc from a key sequence
    t.screen.text = '';
    await t.press('enter'); // Esc closed the list, so Enter sends
    assert.equal(await answer, '@src/app.js @');
  } finally { t.close(); }
});

test('tty: Shift+Enter (both encodings) and Ctrl+J end the line without sending the message', async () => {
  const t = terminal();
  try {
    t.state.atPrompt = true;
    for (const k of ['shiftEnter', 'xtermShiftEnter', 'ctrlJ']) {
      t.ui.takeNewline();
      const answer = t.rl.question('❯ ');
      await t.press('a', k);
      assert.equal(await answer, 'a', k);
      assert.equal(t.ui.takeNewline(), true, k); // cli.js keeps reading the same message
      assert.equal(t.ui.takeNewline(), false, k); // only once
    }
    const answer = t.rl.question('❯ ');
    await t.press('b', 'enter');
    assert.equal(await answer, 'b');
    assert.equal(t.ui.takeNewline(), false); // plain Enter sends
  } finally { t.close(); }
});

test('tty: while a reply runs, typing is kept under the output; Enter queues, /btw asks on the side', async () => {
  const t = terminal();
  const asked = [];
  let interrupted = 0;
  const ta = createTypeahead({ capture: t.ui.capture, onInterrupt: () => { interrupted++; }, onBtw: (q) => asked.push(q) });
  try {
    ta.start();
    await t.press('f', 'i', 'x', ' ', 'i', 't');
    assert.match(t.screen.text, /┃ fix it▌/);
    assert.match(t.screen.text, /enter to queue/);
    assert.equal(t.rl.line, ''); // nothing reached readline
    await t.press('enter');
    assert.deepEqual(ta.queue, ['fix it']);
    assert.match(t.screen.text, /⧗ fix it {2}queued/);
    await t.press('t', 'w', 'o', 'shiftEnter', 'l', 'i', 'n', 'e', 's', 'enter');
    assert.deepEqual(ta.queue, ['fix it', 'two\nlines']);
    assert.match(t.screen.text, /⧗ two \(\+1 line\) {2}queued/);
    await t.press('backspace'); // empty draft: take the last queued message back
    assert.deepEqual(ta.queue, ['fix it']);
    await t.press('ctrlC'); // clears the draft…
    assert.equal(interrupted, 0);
    await t.press('ctrlC'); // …and on an empty draft interrupts
    assert.equal(interrupted, 1);
    for (const ch of '/btw what is x?') await t.press(ch);
    await t.press('enter');
    assert.deepEqual(asked, ['what is x?']);
    assert.deepEqual(ta.queue, ['fix it']); // /btw is not queued
    ta.setAside({ question: 'what is x?', text: 'x is ten', done: true, error: '' });
    assert.match(t.screen.text, /✻ btw what is x\?/);
    assert.match(t.screen.text, /x is ten/);
    ta.stop();
    assert.deepEqual(ta.takeQueue(), ['fix it']);
    // After stop(), keys go back to readline.
    const answer = t.rl.question('❯ ');
    await t.press('o', 'k', 'enter');
    assert.equal(await answer, 'ok');
  } finally { ta.stop(); t.close(); }
});

test('tty: the live rows are lifted before output that reaches them and drawn again after it', async () => {
  const t = terminal();
  try {
    setLive(['ROW-A', 'ROW-B']);
    assert.match(t.screen.text, /\x1bD\x1bD\x1b\[2A\x1b7\x1b\[1E\x1b\[J ?ROW-A\r\nROW-B\x1b8/);
    t.screen.text = '';
    out('\r\x1b[2Kspinner'); // stays on its line: the rows stay put
    assert.equal(t.screen.text, '\r\x1b[2Kspinner');
    t.screen.text = '';
    out('a full line\n'); // reaches the rows: erase first…
    assert.ok(t.screen.text.startsWith('\x1b7\x1b[1E\x1b[J\x1b8a full line\n'), JSON.stringify(t.screen.text));
    await new Promise((r) => setTimeout(r, 60));
    assert.match(t.screen.text, /ROW-A\r\nROW-B/); // …and redraw shortly after
    t.screen.text = '';
    setLive([]);
    assert.equal(t.screen.text, '\x1b7\x1b[1E\x1b[J\x1b8');
  } finally { setLive([]); t.close(); }
});

test('tty: a bracketed paste arrives as one piece; onPaste turns it into a chip and nothing is sent', async () => {
  const pastes = [];
  const t = terminal({ onPaste: (text) => { pastes.push(text); return text.includes('.png') ? '[Image #1] ' : null; } });
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    await t.press('see ', '\x1b[200~"C:\\shots\\a b.png"\x1b[201~');
    assert.deepEqual(pastes, ['"C:\\shots\\a b.png"']);
    assert.equal(t.rl.line, 'see [Image #1] ');
    // A multi-line paste that onPaste leaves alone goes in on one line, not as Enter presses.
    await t.press('\x1b[200~one\rtwo\r\x1b[201~');
    assert.equal(t.rl.line, 'see [Image #1] one two');
    await t.press('enter');
    assert.equal(await answer, 'see [Image #1] one two');
  } finally { t.close(); }
});

test('tty: a paste without bracketed-paste markers (Windows consoles) is not sent by its line breaks', async () => {
  const pastes = [];
  const t = terminal({ onPaste: (text) => { pastes.push(text); return null; } });
  try {
    t.state.atPrompt = true;
    let sent = null;
    const answer = t.rl.question('❯ ').then((a) => { sent = a; return a; });
    await t.press('see ');
    // Pasted text arrives as plain characters, its line breaks as Enter presses, all in one chunk.
    await t.press('one\rtwo\r');
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(sent, null, 'the paste sent the message');
    assert.deepEqual(pastes, ['one\ntwo\n']);
    assert.equal(t.rl.line, 'see one two');
    // A real Enter still sends.
    await t.press('enter');
    assert.equal(await answer, 'see one two');
  } finally { t.close(); }
});

test('tty: "/" later in the message lists skills only; Enter inserts it without sending', async () => {
  const t = terminal();
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    t.screen.text = '';
    await t.press('make a page with /fr');
    assert.match(t.screen.text, /❯ \/frontend-design/);
    assert.match(t.screen.text, /Tab\/Enter insert/);
    assert.doesNotMatch(t.screen.text, /\/help/);
    await t.press('enter');
    assert.equal(t.rl.line, 'make a page with /frontend-design ');
    await t.press('n', 'o', 'w', 'enter');
    assert.equal(await answer, 'make a page with /frontend-design now');
  } finally { t.close(); }
});

test('tty: Esc twice on an empty prompt submits what onDoubleEscape returns', async () => {
  const t = terminal({ onDoubleEscape: () => '/rewind' });
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    await t.press('esc');
    await new Promise((r) => setTimeout(r, 30));
    await t.press('esc');
    // Two quick presses arrive as one "ESC ESC" key, or as two keys: both count.
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(await answer, '/rewind');
  } finally { t.close(); }
});

test('tty: the footer goes under the last row of input that wraps over several rows', async () => {
  const { inputRows } = await import('../src/suggest.js');
  assert.deepEqual(inputRows(2, 'x'.repeat(250), 250, 100), { rows: 3, cursorRow: 2 });
  assert.deepEqual(inputRows(2, 'x'.repeat(250), 10, 100), { rows: 3, cursorRow: 0 });
  const t = terminal();
  try {
    t.state.atPrompt = true;
    const answer = t.rl.question('❯ ');
    await t.press('y'.repeat(150));
    await t.press('\x1b[H'); // Home: cursor on the first row of the input
    t.screen.text = '';
    t.ui.refresh();
    assert.match(t.screen.text, /\x1b7\x1b\[1B\x1b\[1E\x1b\[J/); // one row down past the input before drawing
    await t.press('enter');
    assert.equal((await answer).length, 150);
  } finally { t.close(); }
});

test('tty: while a reply runs, "/" in the draft lists commands; Tab completes', async () => {
  let captured = null;
  const ta = createTypeahead({ capture: (h) => { captured = h; }, getItems: () => [{ name: 'help', desc: 'all' }, { name: 'frontend-design', desc: 'pages', kind: 'skill' }] });
  ta.start();
  try {
    for (const ch of '/he') captured(ch, { name: ch, sequence: ch });
    assert.ok(ta.rows().some((r) => /❯ \/help/.test(r)));
    captured('\t', { name: 'tab', sequence: '\t' });
    assert.equal(ta.takeDraft(), '/help ');
    for (const ch of 'use /fro') captured(ch, { name: ch, sequence: ch });
    captured('\t', { name: 'tab', sequence: '\t' });
    assert.equal(ta.takeDraft(), 'use /frontend-design ');
  } finally { ta.stop(); }
});

if (DRIVER) {
  const realWrite = process.stdout.write.bind(process.stdout);
  const results = [];
  for (const { name, fn } of scenarios) {
    try { await fn(); results.push(`ok ${name}`); } catch (e) { results.push(`fail ${name}: ${String(e.message).replace(/\s*\n\s*/g, ' ⏎ ').slice(0, 400)}`); }
  }
  process.stdout.write = realWrite;
  realWrite('\n' + results.join('\n') + '\n');
  process.exit(0);
}
