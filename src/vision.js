// Images for models that can't take them: a vision model (settings.visionModel; by default
// NVIDIA's Nemotron VL when an NVIDIA key is set) describes each image once, and the description
// goes to the main model as text. Used when a model is marked "vision": false, and when a request
// with images fails and the agent retries without them (agent.js).
import path from 'node:path';
import { streamChat } from './api.js';
import { contentWithImages } from './attachments.js';
import { resolveTarget, keysFor } from './providers.js';
import { imagesOf, shrinkImage, MAX_IMAGES_SENT } from './images.js';

/** The vision model used when settings.visionModel isn't set and an NVIDIA key is. */
export const DEFAULT_VISION_MODEL = 'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b';
/** A description is cut to this many characters. */
const DESCRIPTION_CHARS = 6000;

const DESCRIBE_PROMPT = `Describe this image for an AI coding assistant that cannot see it. Be specific and complete:
- Copy all visible text exactly (code, error messages, labels, terminal output, URLs).
- For a screenshot of an app or web page: the layout, each component and where it sits, colours, and anything that looks broken (overlap, cut-off text, misalignment).
- For a diagram or chart: what it shows, its parts and how they connect, and the values.
- For a photo: what is in it and any details that matter.
Write plain text. Do not guess what is outside the image.`;

const specOf = (t) => `${t.provider?.id}:${t.model}`;

/**
 * The model that describes images, or null when none is set up. Never the model it describes for
 * (`not`): a model that failed with images can't describe them either.
 */
export function visionTarget(session, not = null) {
  const spec = session.settings?.visionModel || (session.providers?.nvidia?.available ? DEFAULT_VISION_MODEL : null);
  if (!spec) return null;
  const t = resolveTarget(spec, session.providers, session.settings);
  if (!t || t.error) return null;
  if (not && specOf(t) === specOf(not)) return null;
  return t;
}

/**
 * Describe the images that will reach the main model as text and have no description yet (the
 * most recent MAX_IMAGES_SENT; older ones are only named). Stores img.description, so each image is
 * described once and the description is saved with the session. Returns how many were described.
 * A failure leaves that image with the plain note; it never throws except on abort.
 */
export async function describeImages(session, target, { signal, emit = () => {} } = {}) {
  if (!target) return 0;
  const todo = imagesOf(session.messages).slice(-MAX_IMAGES_SENT).filter((img) => !img.description && !img.describeFailed);
  if (!todo.length) return 0;
  const name = target.spec ?? specOf(target);
  emit({ type: 'notice', level: 'info', text: `Describing ${todo.length === 1 ? 'an image' : `${todo.length} images`} with ${name} for ${session.model}…` });
  let done = 0;
  for (const img of todo) {
    await shrinkImage(img);
    const content = contentWithImages(DESCRIBE_PROMPT, [img], { vision: true });
    if (typeof content === 'string') { img.describeFailed = true; continue; } // the file is gone
    try {
      const reply = await streamChat({
        provider: target.provider,
        keys: keysFor(target.provider, session.providers, session.settings),
        model: target.model,
        messages: [{ role: 'user', content }],
        thinking: false,
        maxTokens: 2048,
        busyRetries: 2,
        vision: true,
        signal,
      });
      const text = String(reply.content || '').trim();
      if (!text) throw new Error('empty description');
      img.description = text.length > DESCRIPTION_CHARS ? `${text.slice(0, DESCRIPTION_CHARS)}…` : text;
      img.describedBy = name;
      done++;
    } catch (e) {
      if (signal?.aborted) throw e;
      img.describeFailed = true;
      emit({ type: 'notice', level: 'warn', text: `Could not describe ${path.basename(img.path)} with ${name}: ${String(e.message).slice(0, 200)}` });
    }
  }
  return done;
}
