// The desktop window's title bar (12): the mark, and the open project. Windows draws its own buttons over
// the right end (titleBarOverlay in desktop/src/main/window.ts), so the text keeps clear of them.
import type { CSSProperties } from 'react';
import { LogoMark } from './Logo';

const drag = { WebkitAppRegion: 'drag' } as CSSProperties;

export function TitleBar({ folder }: { folder: string | null }) {
  return (
    <div style={drag} className="relative flex h-10 shrink-0 items-center border-b border-border bg-sidebar pl-4 select-none">
      <LogoMark size={18} />
      <p className="pointer-events-none absolute inset-x-[150px] truncate text-center text-[13px] text-muted">{folder ? `${folder} · HieriesCode` : 'HieriesCode'}</p>
    </div>
  );
}
