// The flame: HieriesCode at work, and the mark of UltraCode. Drawn in the current text colour, so
// the place it sits in decides (gold while thinking, red for UltraCode). `lit` lets it flicker;
// under "reduce motion" it stands still (index.css).
export function Ember({ size = 14, lit = false, className = '' }: { size?: number; lit?: boolean; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden data-lit={lit || undefined} className={`ember shrink-0 ${className}`}>
      <path className="ember-flame" fill="currentColor" d="M12.6 1.5c.5 3.6-1.3 5.3-3 7.300C7.900 10.800 5.500 12.700 5.500 16a6.500 6.500 0 0 0 13 .2c0-2.700-1.200-4.500-2.300-6-.4 1.300-1 2.100-2 2.700.5-4.300-.1-8.400-1.600-11.400Z" />
      <path className="ember-core" fill="var(--color-bg)" fillOpacity=".55" d="M12.100 13.200c.1 1.500-.7 2.100-1.400 2.900-.5.6-.9 1.200-.9 2.100a2.400 2.400 0 0 0 4.800 0c0-1.900-1.200-3.300-2.500-5Z" />
    </svg>
  );
}
