// Pasted and dropped files: images go to the model as pictures, other files as text, long pasted
// text as one block. Also reads an image from the clipboard (Alt+V / Ctrl+V at the prompt).
//
// At the prompt an attachment shows as a chip such as [Image #1], [File #2 notes.txt] or
// [Pasted text #3 +40 lines]; the chips are swapped for the real content when the message is sent.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME } from './config.js';

export const IMAGES_DIR = path.join(HOME, 'images');
/** Attachments (images and files together) in one message may add up to this much. */
export const MAX_ATTACHMENT_BYTES = 16 * 1024 ** 3; // 16 GB: two files at the 8 GB per-file upload limit
/** Pastes with at least this many lines, or this many characters, become a [Pasted text] chip. */
export const PASTE_CHIP_LINES = 2;
export const PASTE_CHIP_CHARS = 800;

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/** The image MIME type for a path, or null if it isn't an image we can send. */
export const imageMime = (p) => IMAGE_TYPES[path.extname(String(p)).toLowerCase()] ?? null;

/**
 * Whether a model can read images. Every model is treated as able to, unless its modelOptions
 * say `"vision": false`.
 */
export function supportsVision(provider, model) {
  return provider?.modelOptions?.[model]?.vision !== false;
}

/**
 * A data: URL for an image file, or null when it can't be read. Uses the scaled-down copy made by
 * images.js (img.sendPath) when there is one.
 */
export function dataUrl(img) {
  if (img.sendPath) {
    try { return `data:${img.sendMime ?? imageMime(img.sendPath) ?? 'image/jpeg'};base64,${fs.readFileSync(img.sendPath).toString('base64')}`; } catch { /* cache gone: the original */ }
  }
  try {
    const buf = fs.readFileSync(img.path);
    return `data:${img.mime ?? imageMime(img.path) ?? 'image/png'};base64,${buf.toString('base64')}`;
  } catch { return null; }
}

/** The text that stands in for an image that isn't sent as a picture. why: 'vision' | 'older'. */
function imageNote(img, why) {
  const name = path.basename(img.path);
  if (img.description) return `[Image ${name} (${img.path}), described by ${img.describedBy ?? 'a vision model'}:\n${img.description}\n]`;
  if (why === 'older') return `[earlier image ${name} is not sent again to keep the request small: ${img.path}]`;
  return `[image not shown: this model can't read images (${name})]`;
}

/**
 * OpenAI-style content parts for a user message with images. vision false: a text note (or the
 * image's description) instead. pictures: how many of the images, counted from the last, may go as
 * pictures; the earlier ones get a note.
 */
export function contentWithImages(text, images, { vision = true, pictures = Infinity } = {}) {
  const parts = [{ type: 'text', text: text || '(image)' }];
  const notes = [];
  const firstPicture = images.length - Math.max(0, pictures);
  images.forEach((img, i) => {
    if (!vision) { notes.push(imageNote(img, 'vision')); return; }
    if (i < firstPicture) { notes.push(imageNote(img, 'older')); return; }
    const url = dataUrl(img);
    if (url) parts.push({ type: 'image_url', image_url: { url } });
    else notes.push(`[image no longer available: ${img.path}]`);
  });
  if (notes.length) parts[0].text += '\n\n' + notes.join('\n');
  return parts.length === 1 ? parts[0].text : parts;
}

/** Split pasted text into paths: quoted ("C:\a b\c.png"), file:// URLs, or plain words. */
export function splitPaths(text) {
  const out = [];
  const re = /"([^"]+)"|'([^']+)'|(\S+)/g;
  for (const m of String(text).trim().matchAll(re)) {
    let p = m[1] ?? m[2] ?? m[3];
    if (/^file:\/\//i.test(p)) { try { p = fileURLToPath(p); } catch { /* keep as is */ } }
    if (!m[1] && !m[2] && process.platform !== 'win32') p = p.replace(/\\(.)/g, '$1'); // "a\ b" from macOS/Linux drag and drop
    out.push(p);
  }
  return out;
}

/**
 * If pasted text is nothing but one or more paths to existing files (what dragging a file onto the
 * terminal pastes), return them as absolute paths; otherwise null.
 */
export function pastedFiles(text, cwd = process.cwd()) {
  const t = String(text ?? '').trim();
  if (!t || t.length > 4000) return null;
  const parts = t.includes('\n') ? t.split(/\r?\n/).flatMap((l) => splitPaths(l)) : splitPaths(t);
  if (!parts.length) return null;
  const files = [];
  for (const p of parts) {
    // A bare word like "hello" that happens to be a file in the folder is text, not a drop: require a path shape.
    if (!/[\\/]/.test(p) && !imageMime(p)) return null;
    const full = path.resolve(cwd, p);
    try { if (!fs.statSync(full).isFile()) return null; } catch { return null; }
    files.push(full);
  }
  return files;
}

const gb = (n) => `${(n / 1024 ** 3).toFixed(n < 1024 ** 3 ? 2 : 1)} GB`;

/**
 * Make a pasted or dropped file an attachment: { kind: 'image'|'file', path, mime?, name, size } or
 * { error }. usedBytes: what the message's other attachments already add up to.
 */
export function fileAttachment(full, usedBytes = 0) {
  let st;
  try { st = fs.statSync(full); } catch { return { error: `${full} not found` }; }
  const name = path.basename(full);
  if (usedBytes + st.size > MAX_ATTACHMENT_BYTES) {
    return { error: `${name} (${gb(st.size)}) would take this message's attachments past ${gb(MAX_ATTACHMENT_BYTES)}` };
  }
  const mime = imageMime(full);
  if (mime) return { kind: 'image', path: full, mime, name, size: st.size };
  return { kind: 'file', path: full, name, size: st.size };
}

/** Bytes the file attachments in a list add up to. */
export const attachedBytes = (list) => list.reduce((n, a) => n + (a.size ?? 0), 0);

/** A chip's label at the prompt. */
export function chipLabel(a, n) {
  if (a.kind === 'image') return `[Image #${n}]`;
  if (a.kind === 'file') return `[File #${n} ${a.name}]`;
  const lines = a.text.split('\n').length;
  return `[Pasted text #${n} +${lines} lines]`;
}

const looksBinary = (buf) => buf.subarray(0, 8000).includes(0);

/**
 * Replace the chips in a message with their content.
 * Returns { text, images: [{ path, mime }], notes: [..] }. Chips the user deleted are dropped.
 */
export function expandChips(text, attachments, cwd = process.cwd()) {
  const images = [];
  const notes = [];
  const blocks = [];
  let out = String(text);
  attachments.forEach((a, i) => {
    const label = chipLabel(a, i + 1);
    if (!out.includes(label)) return;
    if (a.kind === 'paste') {
      out = out.split(label).join(a.text);
      return;
    }
    if (a.kind === 'image') {
      images.push({ path: a.path, mime: a.mime });
      notes.push(`Attached image ${a.name}`);
      return;
    }
    // Read beforehand by files.js prepareDroppedFiles (PDF, Office, zip, media…).
    if (a.block) { blocks.push(a.block); notes.push(`Attached ${a.name}${a.info ? ` (${a.info})` : ''}`); return; }
    let buf;
    try { buf = fs.readFileSync(a.path); } catch { notes.push(`Could not read ${a.path}`); return; }
    if (looksBinary(buf)) { notes.push(`${a.name} is a binary file; only its path was sent`); blocks.push(`<file path="${a.path}">(binary file, content not included)</file>`); return; }
    const shown = path.relative(cwd, a.path);
    const p = (shown.startsWith('..') || path.isAbsolute(shown) ? a.path : shown).replace(/\\/g, '/');
    let body;
    try { body = buf.toString('utf8'); } catch { notes.push(`${a.name} is too large to turn into text; only its path was sent`); blocks.push(`<file path="${p}">(too large to include)</file>`); return; }
    blocks.push(`<file path="${p}">\n${body}\n</file>`);
    notes.push(`Attached ${a.name}`);
  });
  return { text: blocks.length ? `${out}\n\n${blocks.join('\n\n')}` : out, images, notes };
}

const run = (cmd, args, timeoutMs = 8000) => new Promise((resolve) => {
  let stdout = '';
  let child;
  try { child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { resolve({ code: -1, stdout: '' }); return; }
  const timer = setTimeout(() => child.kill(), timeoutMs);
  child.stdout.on('data', (d) => { stdout += d; });
  child.on('error', () => { clearTimeout(timer); resolve({ code: -1, stdout }); });
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout }); });
});

/**
 * What the clipboard holds that can be attached: { images: [path] } (saved as PNG under
 * ~/.hierieschat/images), { files: [paths] } (files copied in Explorer/Finder), or {} for nothing.
 */
export async function readClipboard() {
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  const file = path.join(IMAGES_DIR, `paste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`);
  const saved = () => { try { return fs.statSync(file).size > 0; } catch { return false; } };
  if (process.platform === 'win32') {
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing;',
      '$f = [System.Windows.Forms.Clipboard]::GetFileDropList(); if ($f -and $f.Count) { $f | ForEach-Object { "FILE:" + $_ }; exit 0 }',
      `$i = [System.Windows.Forms.Clipboard]::GetImage(); if ($i) { $i.Save('${file.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png); 'IMAGE' }`,
    ].join(' ');
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', ps]);
    const files = r.stdout.split(/\r?\n/).filter((l) => l.startsWith('FILE:')).map((l) => l.slice(5).trim()).filter(Boolean);
    if (files.length) return { files };
    return saved() ? { images: [file] } : {};
  }
  if (process.platform === 'darwin') {
    const r = await run('osascript', ['-e', 'try', '-e', 'set d to the clipboard as «class PNGf»',
      '-e', `set f to open for access POSIX file "${file}" with write permission`, '-e', 'write d to f', '-e', 'close access f', '-e', 'return "IMAGE"',
      '-e', 'on error', '-e', 'return ""', '-e', 'end try']);
    if (r.stdout.includes('IMAGE') && saved()) return { images: [file] };
    const u = await run('osascript', ['-e', 'try', '-e', 'POSIX path of (the clipboard as «class furl»)', '-e', 'on error', '-e', 'return ""', '-e', 'end try']);
    const p = u.stdout.trim();
    return p ? { files: [p] } : {};
  }
  // Linux: Wayland first, then X11.
  for (const [cmd, args] of [['wl-paste', ['--no-newline', '--type', 'image/png']], ['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']]]) {
    const out = await new Promise((resolve) => {
      let child;
      try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { resolve(null); return; }
      const chunks = [];
      child.stdout.on('data', (d) => chunks.push(d));
      child.on('error', () => resolve(null));
      child.on('close', (code) => resolve(code === 0 ? Buffer.concat(chunks) : null));
    });
    if (out?.length && out.subarray(1, 4).toString() === 'PNG') { fs.writeFileSync(file, out); return { images: [file] }; }
  }
  return {};
}
