// Full-screen mode building blocks: the transcript buffer, the key parser and the input editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Transcript } from '../src/tui/vt.js';
import { createKeyParser } from '../src/tui/keys.js';
import { Editor } from '../src/tui/editor.js';
import { wordmarkGrid } from '../src/wordmark.js';

test('tui: the transcript handles spinner redraws, wrapping and menus that redraw upwards', () => {
  const t = new Transcript(20);
  t.write('hello\nspin 1');
  t.write('\r\x1b[2Kspin 2\n');
  t.write('a line that is longer than twenty\n');
  t.write('menu 1\nmenu 2\n\x1b[2A\r\x1b[Jpicked\n');
  assert.equal(t.text(), 'hello\nspin 2\na line that is longe\nr than twenty\npicked\n');
});

test('tui: the transcript keeps colours per cell', () => {
  const t = new Transcript(10);
  t.write('\x1b[1;38;2;255;0;0mred\x1b[0m ok');
  assert.match(t.render(0, 6), /\x1b\[1;38;2;255;0;0mred\x1b\[0m ok/);
});

test('tui: keys, Shift+Enter, Shift+Tab, paste and the mouse wheel are parsed', async () => {
  const ev = [];
  const p = createKeyParser((e) => ev.push(e));
  p.feed('a\x1b[13;2u\r\x1b[Z\x1b[200~x\r\ny\x1b[201~\x1b[<65;1;1M\x03');
  p.feed('\x1b');
  await new Promise((r) => setTimeout(r, 80));
  const names = ev.map((e) => (e.type === 'key' ? (e.ctrl ? 'C-' : '') + (e.shift ? 'S-' : '') + e.name : `${e.type}:${e.text ?? e.dir}`));
  assert.deepEqual(names, ['a', 'S-enter', 'return', 'S-tab', 'paste:x\ny', 'wheel:1', 'C-c', 'escape']);
});

test('tui: the editor inserts, moves, keeps history and wraps', () => {
  const e = new Editor();
  for (const ch of 'hello') e.key({ name: ch, ch });
  e.key({ name: 'enter', shift: true });
  for (const ch of 'world') e.key({ name: ch, ch });
  assert.equal(e.text, 'hello\nworld');
  e.key({ name: 'w', ctrl: true });
  assert.equal(e.text, 'hello\n');
  assert.equal(e.key({ name: 'return' }), 'submit');
  e.remember('first'); e.clear();
  e.key({ name: 'up' });
  assert.equal(e.text, 'first');
  e.set('abcdefgh');
  assert.deepEqual(e.layout(3).rows, ['abc', 'def', 'gh']);
});

test('tui: the wordmark fits a 100-column terminal and has a narrow size', () => {
  assert.ok(wordmarkGrid('HIERIES', 'CHAT', 2).width <= 94);
  assert.ok(wordmarkGrid('HIERIES', 'CHAT', 1).width <= 60);
});

/** A full-screen app with stdout captured; run(fn) gets { tui, screen, send } and cleans up. */
async function withTui(fn, { items = [] } = {}) {
  const { createTui } = await import('../src/tui/app.js');
  const { stripAnsi } = await import('../src/ui.js');
  const written = [];
  const realWrite = process.stdout.write;
  const tick = () => new Promise((r) => setTimeout(r, 40));
  process.stdout.write = (s) => { written.push(String(s)); return true; };
  const tui = createTui({ getState: () => ({ mode: 'auto', model: 'm', busy: false, todos: [], files: [], cwd: '~', version: 'x', tip: '' }), getItems: () => items, getCwd: () => process.cwd() });
  const send = async (text) => { const p = tui.readInput(); process.stdin.emit('data', text + '\r'); return p; };
  // Everything drawn since the last call (the first call: since start), after the next frame.
  const screen = async () => { tui.redraw(); await tick(); const s = stripAnsi(written.join('')); written.length = 0; return s; };
  try {
    tui.start();
    await fn({ tui, send, screen });
  } finally {
    tui.stop();
    process.stdout.write = realWrite;
  }
}

test('tui: /clear empties the chat pane and stays in the session view', async () => {
  await withTui(async ({ tui, send, screen }) => {
    assert.equal(await send('hello there'), 'hello there');
    tui.transcript.write('OLD-TRANSCRIPT-LINE\n');
    assert.match(await screen(), /OLD-TRANSCRIPT-LINE/);
    assert.equal(await send('/clear'), '/clear');
    tui.clearSession();
    const s = await screen();
    assert.doesNotMatch(s, /OLD-TRANSCRIPT-LINE/);
    assert.doesNotMatch(s, /HieriesTechCompany/); // not the home screen
    assert.match(s, /Conversation cleared/);
    assert.equal(tui.transcript.text().trim(), '');
  });
});

test('tui: /clear typed on the home screen stays on the home screen', async () => {
  await withTui(async ({ tui, send, screen }) => {
    assert.match(await screen(), /HieriesTechCompany/);
    await send('/clear');
    tui.clearSession();
    assert.match(await screen(), /HieriesTechCompany/);
  });
});

test('tui: "/" later in the message lists skills and inserts the picked one', async () => {
  const items = [
    { name: 'help', desc: 'all commands', kind: 'builtin' },
    { name: 'review', desc: 'review the diff', kind: 'skill', args: '<task>' },
    { name: 'release', desc: 'cut a release', kind: 'command' },
  ];
  await withTui(async ({ tui, screen }) => {
    const p = tui.readInput();
    await screen();
    process.stdin.emit('data', 'please /');
    let s = await screen();
    assert.match(s, /\/review/);
    assert.match(s, /\/release/);
    assert.doesNotMatch(s, /\/help/); // built-in commands only run from the start of the prompt
    process.stdin.emit('data', 'rev');
    assert.doesNotMatch(await screen(), /\/release/);
    process.stdin.emit('data', '\r'); // Enter inserts the skill; it doesn't send the message
    process.stdin.emit('data', 'this file\r');
    assert.equal(await p, 'please /review this file');
  }, { items });
});

test('tui: ask_user questions use dialogs with multi-select and a typed Other', async () => {
  const { createAskQuestions } = await import('../src/askquestions.js');
  await withTui(async ({ tui, screen }) => {
    const key = async (...ks) => { for (const k of ks) { process.stdin.emit('data', k); await new Promise((r) => setTimeout(r, 40)); } };
    const typed = [];
    const aq = createAskQuestions({ select: (o) => tui.select(o), ask: async () => typed.shift() ?? '', print: () => {} });
    const qs = [
      { header: 'Mode', question: 'Pick one', multiSelect: false, options: [{ label: 'fast', description: 'quick' }, { label: 'slow' }] },
      { header: 'Opts', question: 'Pick some', multiSelect: true, options: [{ label: 'a' }, { label: 'b' }] },
    ];
    let p = aq(qs);
    await key();
    const s = await screen();
    assert.match(s, /Pick one/);
    assert.match(s, /quick/);
    assert.match(s, /Other \(type your own\)/);
    await key('\x1b[B', '\r'); // slow
    await key(' ', '\x1b[B', ' ', '\r'); // a, b
    assert.deepEqual(await p, { answers: [{ selected: ['slow'], other: null }, { selected: ['a', 'b'], other: null }] });
    assert.match(await screen(), /\[x\] a/);

    typed.push('free text');
    p = aq([qs[0]]);
    await key('\x1b[A', '\r'); // wraps to Other
    assert.deepEqual(await p, { answers: [{ selected: [], other: 'free text' }] });

    p = aq(qs);
    await key('\x1b');
    await new Promise((r) => setTimeout(r, 80)); // a bare Esc is disambiguated after a short wait
    assert.deepEqual(await p, { cancelled: true });
  });
});
