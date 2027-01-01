// Looks for a newer version on GitHub Releases, for the installer from the website only: the Store
// updates its own copy, and its rules forbid anything else. It never downloads or runs anything. It
// says there is a new version and opens its release page, where the changes and the installer are.
import { app, net } from 'electron';

export interface Release { version: string; url: string }

const RELEASES = 'https://api.github.com/repos/Masood-zone/HieriesCode/releases?per_page=20';
const PAGE = 'https://github.com/Masood-zone/HieriesCode/releases/tag/';
const TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;
const EVERY_MS = 24 * 60 * 60 * 1000;

const newer = (a: number[], b: number[]): boolean => {
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
};

/** The newest desktop release above `current` in GitHub's answer, or null. The CLI's tags, drafts and previews don't count. */
export function newestRelease(list: unknown, current: string): Release | null {
  let best = current.split('.').map(Number);
  let found: Release | null = null;
  for (const r of Array.isArray(list) ? list as { tag_name?: unknown; draft?: unknown; prerelease?: unknown }[] : []) {
    const m = r && !r.draft && !r.prerelease ? TAG.exec(String(r.tag_name)) : null;
    if (!m) continue;
    const version = m.slice(1).map(Number);
    if (newer(version, best)) { best = version; found = { version: version.join('.'), url: PAGE + m[0] }; }
  }
  return found;
}

/** Check now and once a day. Offline or refused: silently try again the next day. */
export function watchReleases(onNew: (r: Release) => void): void {
  if (!app.isPackaged || process.windowsStore) return;
  let told = app.getVersion();
  const check = async (): Promise<void> => {
    try {
      const res = await net.fetch(RELEASES, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15_000) });
      const found = res.ok ? newestRelease(await res.json(), told) : null;
      if (found) { told = found.version; onNew(found); }
    } catch { /* offline */ }
  };
  void check();
  setInterval(() => void check(), EVERY_MS).unref();
}
