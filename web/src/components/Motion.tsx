// The app's few animations: the side panel, dialogs, approval cards and new conversation rows.
// Everything lasts 120–180 ms, nothing bounces, nothing runs per streamed token, and under the
// system's "reduce motion" setting it all happens at once. Menus keep their CSS pop (index.css).
import type { ReactNode } from 'react';
import { AnimatePresence, domAnimation, LazyMotion, MotionConfig, useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';

const EASE = [0.2, 0, 0, 1] as const;

/** Gives the animated elements below their engine and timing. Nesting it is harmless. */
export function MotionRoot({ children }: { children: ReactNode }) {
  const still = useReducedMotion();
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user" transition={{ duration: still ? 0 : 0.16, ease: EASE }}>{children}</MotionConfig>
    </LazyMotion>
  );
}

/** Lets a dialog or panel finish leaving before it is taken away. */
export function Presence({ children }: { children: ReactNode }) {
  return <MotionRoot><AnimatePresence initial={false}>{children}</AnimatePresence></MotionRoot>;
}

/** The dimmed page behind a dialog, fading in and out with it. Clicking it closes the dialog. */
export function Backdrop({ onClose, onKeyDown, children }: { onClose: () => void; onKeyDown?: (e: React.KeyboardEvent) => void; children: ReactNode }) {
  const outside = (e: React.MouseEvent) => { if (e.target === e.currentTarget) onClose(); };
  return (
    <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, pointerEvents: 'none' }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-text/25 p-6"
      onMouseDown={outside} onKeyDown={onKeyDown}>
      <m.div initial={{ y: 8, scale: 0.98 }} animate={{ y: 0, scale: 1 }} exit={{ y: 4, scale: 0.99 }} className="flex w-full justify-center" onMouseDown={outside}>{children}</m.div>
    </m.div>
  );
}

/** A panel that slides in from the right edge. */
export function SideSlide({ className, children }: { className: string; children: ReactNode }) {
  return <m.aside aria-label="Side panel" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }} className={className}>{children}</m.aside>;
}

/** A card that rises into place once (an approval, a new turn). still: it was already there, so don't. */
export function Rise({ className, still = false, children }: { className?: string; still?: boolean; children: ReactNode }) {
  return <m.div initial={still ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className={className}>{children}</m.div>;
}
