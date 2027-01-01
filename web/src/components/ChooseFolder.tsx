// The desktop app's first screen: which project to work in. The agent reads and changes files in the
// folder it is given, so it never starts in one the user didn't choose.
import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { platform } from '../platform';
import { LogoMark } from './Logo';

export function ChooseFolder({ onOpen }: { onOpen: (cwd: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const choose = async () => {
    setError(null);
    try {
      const dir = await platform.pickFolder?.();
      if (dir) onOpen(dir);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <main className="flex h-full flex-col items-center justify-center px-8 pb-16 text-center">
      <LogoMark size={56} />
      <h1 className="mt-6 font-display text-[28px] font-semibold tracking-tight">Choose a project folder</h1>
      <p className="mt-2 max-w-[440px] text-[15px] text-muted">HieriesCode reads and edits files in the folder you pick. You decide what needs your approval, and you can switch projects at any time.</p>
      <button type="button" autoFocus onClick={() => void choose()} className="mt-7 inline-flex items-center gap-2 rounded-control bg-primary px-5 py-3 text-[15px] font-medium text-on-primary">
        <FolderOpen size={17} />Open folder…
      </button>
      {error && <p role="alert" className="mt-4 text-[14px] text-danger">{error}</p>}
    </main>
  );
}
