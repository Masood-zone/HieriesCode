import { describe, expect, it } from 'vitest';
import { CHANGELOG, hasUnseenRelease, markReleaseSeen } from './changelog';

describe('changelog', () => {
  it('lists releases newest first, each with something added or updated', () => {
    const v = CHANGELOG.map((r) => r.version.split('.').map(Number));
    for (let i = 1; i < v.length; i++) expect(v[i - 1] > v[i] || v[i - 1].some((n, k) => n !== v[i][k] && n > v[i][k])).toBe(true);
    for (const r of CHANGELOG) expect(r.added.length + r.updated.length).toBeGreaterThan(0);
  });
  it('opens once after an update, never on a first visit', () => {
    localStorage.clear();
    expect(hasUnseenRelease('2.10.0')).toBe(false); // first visit: remembered, not shown
    localStorage.setItem('hieries.changelogSeen', '2.9.0');
    expect(hasUnseenRelease('2.10.0')).toBe(true);
    markReleaseSeen('2.10.0');
    expect(hasUnseenRelease('2.10.0')).toBe(false);
  });
});
