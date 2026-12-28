import { useId } from "react";

/** Kaffekop. Når koppen fyldes, stiger kaffen på ca. et halvt sekund (ikke ved reduceret bevægelse). */
export function Kop({ fyldt, className }: { fyldt: boolean; className?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 104 92" fill="none" aria-hidden="true" focusable="false" className={className}>
      <defs>
        <clipPath id={id}>
          <path d="M20 32h54l-4.8 38a8 8 0 0 1-8 7H32.8a8 8 0 0 1-8-7z" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id})`}>
        <g
          className="transition-transform duration-500 ease-out motion-reduce:transition-none"
          style={{ transform: fyldt ? "translateY(0px)" : "translateY(46px)" }}
        >
          <rect x="18" y="32" width="58" height="46" fill="var(--kop-brun)" />
          <rect x="18" y="32" width="58" height="6" fill="var(--kop-crema)" />
        </g>
      </g>
      <g stroke="var(--kop-brun)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 22h58l-6 48a8 8 0 0 1-8 7H32a8 8 0 0 1-8-7z" />
        <path d="M75 32h6a11 11 0 0 1 0 25h-9" />
        <path d="M12 85h70" />
      </g>
    </svg>
  );
}
