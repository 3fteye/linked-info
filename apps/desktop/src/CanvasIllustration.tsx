import { useId } from "react";

// Decorative example only. It never creates nodes or receives workspace data.
export function CanvasIllustration() {
  const id = useId();
  return (
    <svg aria-hidden="true" className="canvas-illustration" viewBox="0 0 312 164" fill="none">
      <defs>
        <linearGradient id={id} x1="0" x2="1" y1="0" y2="1">
          <stop stopColor="var(--illustration-top)" />
          <stop offset="1" stopColor="var(--illustration-bottom)" />
        </linearGradient>
      </defs>
      <g stroke="currentColor" strokeWidth="1.3">
        <ellipse cx="156" cy="87" rx="121" ry="45" strokeDasharray="3 6" opacity=".36" transform="rotate(-16 156 87)" />
        <path d="M64 92C106 92 70 65 124 65M191 90C232 90 205 55 247 55" opacity=".86" />
        <path d="M144 107Q148 146 225 130" strokeDasharray="3 5" opacity=".6" />
      </g>
      <g transform="rotate(-10 48 99)">
        <rect x="19" y="76" width="55" height="45" rx="8" fill="var(--tile)" stroke="var(--art-mint)" />
        <path d="m29 90 3 3 5-6m-8 16 3 3 5-6m7-9h18m-18 13h11" stroke="var(--art-mint)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
        <circle cx="74" cy="95" r="3.5" fill="var(--art-mint)" />
      </g>
      <g transform="rotate(10 261 56)">
        <rect x="235" y="32" width="54" height="45" rx="8" fill="var(--tile)" stroke="var(--art-sun)" />
        <path d="m244 66 11-13 6 7 5-5 12 11Z" fill="var(--art-sun)" opacity=".8" />
        <circle cx="271" cy="46" r="4" fill="var(--art-sun)" />
        <circle cx="235" cy="59" r="3.5" fill="var(--art-sun)" />
      </g>
      <rect x="111" y="29" width="95" height="90" rx="13" transform="rotate(9 158 74)" stroke="currentColor" fill="var(--tile)" opacity=".56"/>
      <g transform="rotate(-5 153 83)" stroke="currentColor">
        <rect x="102" y="38" width="101" height="87" rx="12" fill={`url(#${id})`} strokeWidth="1.6"/>
        <path d="M103 65h99" opacity=".5" />
        <circle cx="118" cy="52" r="3" fill="currentColor" />
        <path d="M129 52h31" strokeLinecap="round" strokeWidth="4" />
        <path d="M118 81h68m-68 12h53m-53 12h35" strokeWidth="4" strokeLinecap="round" opacity=".55" />
        <circle cx="102" cy="80" r="4" fill="var(--tile)" strokeWidth="2" />
        <circle cx="203" cy="80" r="4" fill="var(--tile)" strokeWidth="2" />
      </g>
      <path d="m185 119 9 29 5-11 11-4Z" fill="currentColor" stroke="var(--canvas)" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M76 27q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11Zm145-16q.5 7 7 8-6.5 1-7 8-.5-7-7-8 6.5-1 7-8Z" fill="currentColor"/>
      <circle cx="236" cy="128" r="4.5" fill="var(--art-mint)" />
      <circle cx="95" cy="139" r="3" fill="var(--art-sun)" />
      <circle cx="30" cy="46" r="2" fill="currentColor" />
    </svg>
  );
}
