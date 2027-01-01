// Which models send the conversation off this computer, and the switch that stops them.
// The CLI has no switch (the user picked the provider and logged in). The desktop app installs one:
// until the user agrees, no request with their messages or files goes to an online provider,
// whoever sends it: the main model, a fallback, an agent, a summary or the image describer.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True when requests for this model stay on this computer. */
export function staysLocal(provider, model = '') {
  if (!provider?.local) return false;
  if (/[-:]cloud$/i.test(String(model ?? ''))) return false; // Ollama runs its "cloud" models on its own servers
  try { return LOOPBACK.has(new URL(provider.baseUrl).hostname); } catch { return false; }
}

let agreed = null;
/** agreed(): whether the user lets online providers receive their messages. null: don't ask (the CLI). */
export function setOnlineGate(fn) { agreed = fn ?? null; }

export const needsConsent = (provider, model) => !!agreed && !staysLocal(provider, model) && !agreed();

/** Throws before anything is sent when the user hasn't agreed. */
export function assertMaySend(provider, model) {
  if (!needsConsent(provider, model)) return;
  throw Object.assign(new Error(`You haven't agreed to send messages to online providers, so nothing was sent to ${provider?.name ?? 'the provider'}.`), { code: 'NO_CONSENT' });
}
