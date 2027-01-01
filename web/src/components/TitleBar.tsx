// The desktop window's title bar (12): the mark, and the open project. The system draws its own buttons over
// the right end, or the left end on a Mac (desktop/src/main/window.ts), so the mark and text keep clear of them.
import type { CSSProperties } from 'react';
import { system } from '../platform';
import { LogoMark } from './Logo';

const drag = { WebkitAppRegion: 'drag' } as CSSProperties;

export function TitleBar({ folder }: { folder: string | null }) {
  return (
    <div style={drag} className={`relative flex h-10 shrink-0 items-center border-b border-border bg-sidebar select-none ${system === 'darwin' ? 'pl-[84px]' : 'pl-4'}`}>
      <LogoMark size={18} />
      <p className="pointer-events-none absolute inset-x-[150px] truncate text-center text-[13px] text-muted">{folder ? `${folder} · HieriesCode` : 'HieriesCode'}</p>
    </div>
  );
}
