// A thought turning into pages: a cloud of ideas on the left, a trail of
// sparks, and an open book on the right whose lines are filling in.
// Decorative only, so it is hidden from assistive technology.

export default function HeroIllustration({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 480 360"
      aria-hidden="true"
      focusable="false"
      className={className}
      data-testid="hero-illustration"
    >
      {/* soft ground */}
      <ellipse cx="300" cy="318" rx="170" ry="22" className="fill-sage" />

      {/* thought cloud */}
      <g>
        <circle cx="92" cy="104" r="44" className="fill-sun" />
        <circle cx="140" cy="84" r="52" className="fill-sun" />
        <circle cx="190" cy="108" r="40" className="fill-sun" />
        <rect x="70" y="104" width="140" height="44" rx="22" className="fill-sun" />
        <circle cx="74" cy="176" r="10" className="fill-sun" />
        <circle cx="54" cy="204" r="6" className="fill-sun" />
        {/* scribbled ideas */}
        <path d="M100 100c10-12 22 10 34-2s22 12 36-2" className="stroke-cta" strokeWidth="5" strokeLinecap="round" fill="none" />
        <path d="M104 126h66" className="stroke-ink" strokeWidth="5" strokeLinecap="round" />
        <path d="M120 74h40" className="stroke-ink" strokeWidth="5" strokeLinecap="round" />
      </g>

      {/* trail of sparks from the cloud to the book */}
      <path
        d="M212 132c40 6 52 48 92 52"
        className="stroke-cta"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray="2 12"
        fill="none"
      />
      <path d="M238 112l5 10 10 5-10 5-5 10-5-10-10-5 10-5z" className="fill-cta" />
      <path d="M318 150l4 8 8 4-8 4-4 8-4-8-8-4 8-4z" className="fill-sun" />

      {/* open book */}
      <g>
        <path d="M300 214c-34-18-76-22-112-12v96c36-10 78-6 112 12z" className="fill-blush" />
        <path d="M300 214c34-18 76-22 112-12v96c-36-10-78-6-112 12z" className="fill-blush" />
        <path d="M300 206c-32-16-70-20-104-10v92c34-10 72-6 104 10z" className="fill-white" />
        <path d="M300 206c32-16 70-20 104-10v92c-34-10-72-6-104 10z" className="fill-white" />
        <path d="M300 206v92" className="stroke-ink" strokeWidth="3" />
        {/* lines already written on the left page */}
        <path d="M214 214c22-5 46-4 70 4M214 236c22-5 46-4 70 4M214 258c22-5 46-4 70 4" className="stroke-ink" strokeWidth="4" strokeLinecap="round" fill="none" />
        {/* lines appearing on the right page */}
        <path d="M316 218c22-8 46-9 70-4" className="stroke-cta" strokeWidth="4" strokeLinecap="round" fill="none" />
        <path d="M316 240c14-5 28-6 42-4" className="stroke-cta" strokeWidth="4" strokeLinecap="round" fill="none" />
        <circle cx="366" cy="236" r="5" className="fill-cta" />
      </g>
    </svg>
  );
}
