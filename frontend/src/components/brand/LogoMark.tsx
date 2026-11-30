// The Auto Author mark: a bold A whose crossbar is a pen stroke, on a warm
// yellow disc. The same drawing is src/app/icon.svg (the favicon source), so
// change both together. Colors come from the marketing palette in
// marketing.css. Decorative next to the "Auto Author" name, so it is hidden
// from assistive technology; the link text carries the name.

export default function LogoMark({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
      className={className}
      data-testid="logo-mark"
    >
      <circle cx="32" cy="32" r="31" className="fill-sun" />
      <path d="M32 10L50 52H41.5L32 28.5 22.5 52H14Z" className="fill-ink" />
      <path
        d="M12 41c8-3.5 18-4.5 28-2.2 4.2 1 8.4 0.6 12.5-1.6"
        className="stroke-cta"
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}
