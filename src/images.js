// Images are sent to the model as base64 inside every request of a turn. A full-size screenshot
// or photo (several MB, 4000+ px) makes requests huge and is a common cause of 413/5xx errors from
// hosted APIs (NVIDIA NIM answers 503). Before an image is sent it is scaled down to what vision
// models actually use, re-encoded, and cached; the original file is never touched.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { IMAGES_DIR } from './attachments.js';

/** Longest side sent to the model. Vision models downscale to about this anyway. */
export const MAX_SIDE = 1568;
/** Images at most this big, and no wider or taller than MAX_SIDE, are sent unchanged. */
export const SEND_AS_IS_BYTES = 750 * 1024;
/** Where the scaled-down copies are kept. */
export const SENT_DIR = path.join(IMAGES_DIR, 'sent');
/** Only this many of the most recent images go as pictures; older ones are named in a note. */
export const MAX_IMAGES_SENT = 8;

let sharpLoad;
/** sharp, loaded on first use; null when it isn't installed or can't load on this platform. */
async function loadSharp() {
  sharpLoad ??= import('sharp').then((m) => m.default ?? m).catch(() => null);
  return sharpLoad;
}

/**
 * Give an image a smaller copy to send (img.sendPath, img.sendMime) when it needs one. img.sendPath
 * becomes null when the original is fine as it is, so the check isn't repeated. Never throws: on
 * any problem the original is sent, as before.
 */
export async function shrinkImage(img) {
  if (!img?.path || img.sendPath !== undefined) {
    if (img?.sendPath && !fs.existsSync(img.sendPath)) delete img.sendPath; // cache cleared: redo
    else return img;
  }
  let st;
  try { st = fs.statSync(img.path); } catch { return img; } // gone: dataUrl reports it
  const sharp = await loadSharp();
  if (!sharp) return img;
  try {
    const meta = await sharp(img.path).metadata();
    const big = Math.max(meta.width ?? 0, meta.height ?? 0) > MAX_SIDE;
    const sendable = ['jpeg', 'png', 'webp'].includes(meta.format) && !(meta.pages > 1);
    if (!big && sendable && st.size <= SEND_AS_IS_BYTES) { img.sendPath = null; return img; }

    const alpha = !!meta.hasAlpha;
    const key = crypto.createHash('sha1').update(`${img.path}|${st.size}|${st.mtimeMs}|${MAX_SIDE}`).digest('hex').slice(0, 20);
    const out = path.join(SENT_DIR, `${key}.${alpha ? 'png' : 'jpg'}`);
    if (!fs.existsSync(out)) {
      fs.mkdirSync(SENT_DIR, { recursive: true });
      let pipe = sharp(img.path) // first frame of an animated GIF/WebP
        .rotate() // apply EXIF orientation
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true });
      pipe = alpha ? pipe.png({ compressionLevel: 9, palette: true }) : pipe.flatten({ background: '#ffffff' }).jpeg({ quality: 85, mozjpeg: true });
      const tmp = `${out}.${process.pid}.tmp`;
      await pipe.toFile(tmp);
      fs.renameSync(tmp, out);
    }
    // Re-encoding a small, already compact image can make it bigger: keep the original then.
    if (!big && sendable && fs.statSync(out).size >= st.size) { img.sendPath = null; return img; }
    img.sendPath = out;
    img.sendMime = alpha ? 'image/png' : 'image/jpeg';
  } catch {
    // Not an image sharp can read (or a broken file): send the original and let the API decide.
  }
  return img;
}

/** Every image on the user messages of a conversation. */
export const imagesOf = (messages) => messages.flatMap((m) => (m.role === 'user' && Array.isArray(m.images) ? m.images : []));

/** Prepare the images that will be sent as pictures (the most recent MAX_IMAGES_SENT). */
export async function prepareImages(messages) {
  const recent = imagesOf(messages).slice(-MAX_IMAGES_SENT);
  for (const img of recent) await shrinkImage(img);
}
