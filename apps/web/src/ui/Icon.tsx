// A small set of line icons drawn for this app (24×24 grid, 2 px strokes in
// currentColor). Inline SVG, not an icon font or data: URI: nothing to
// download, works offline, and the CSP (img-src 'self' blob:) stays as is.
//
// Icons are decoration next to text that says the same thing: always
// aria-hidden, and never a <title>, so an element's text stays exactly its words.

import type { ReactElement } from 'react';

const PATHS = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.8 2.8L16.5 9.5" />
    </>
  ),
  alert: (
    <>
      <path d="M10.3 4.2L2.6 17.6A2 2 0 004.3 20.6h15.4a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z" />
      <path d="M12 9.5v4.5M12 17.2v.1" />
    </>
  ),
  alertCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.3v.1" />
    </>
  ),
  xCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </>
  ),
  exclaim: <path d="M12 5.5v8M12 18.2v.3" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.7v.1" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.2 2" />
    </>
  ),
  offline: (
    <>
      <path d="M3 3l18 18" />
      <path d="M8.5 8.6A9.6 9.6 0 002 11.3M12 6.3a12 12 0 019.9 5M6 14.6a6.5 6.5 0 014.5-2.3M14.5 12.6a6.5 6.5 0 013.4 2" />
      <path d="M12 18.5v.1" />
    </>
  ),
  cloudOff: (
    <>
      <path d="M3 3l18 18" />
      <path d="M7.4 8.2A5 5 0 007 18h9.6M19.3 16.7A4 4 0 0017 9.2h-.6A6.5 6.5 0 0010 5.3" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 018 0v3" />
    </>
  ),
  printer: (
    <>
      <path d="M7 9V3.5h10V9" />
      <rect x="3.5" y="9" width="17" height="8" rx="2" />
      <path d="M7 14.5h10v6H7z" />
    </>
  ),
  devices: (
    <>
      <rect x="2.5" y="5" width="13" height="9.5" rx="1.5" />
      <path d="M1.5 18h15" />
      <rect x="17" y="8.5" width="5" height="10" rx="1.2" />
    </>
  ),
  sync: (
    <>
      <path d="M20 11a8 8 0 00-14.3-4.3L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M4 13a8 8 0 0014.3 4.3L20 15.5" />
      <path d="M20 20v-4.5h-4.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z" />
      <path d="M8.8 12l2.3 2.3 4.2-4.3" />
    </>
  ),
  arrowLeft: <path d="M19 12H5.5M11 5.5L4.5 12l6.5 6.5" />,
  arrowRight: <path d="M5 12h13.5M13 5.5l6.5 6.5-6.5 6.5" />,
  logout: (
    <>
      <path d="M9.5 20.5H5.5a1.5 1.5 0 01-1.5-1.5V5a1.5 1.5 0 011.5-1.5h4" />
      <path d="M16 16.5l4.5-4.5L16 7.5M20.5 12H9.5" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h6" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
      <circle cx="9" cy="9" r="1.8" />
      <path d="M20.5 15.5l-5-5-11 10" />
    </>
  ),
  upload: (
    <>
      <path d="M12 15.5V4M7 8.5l5-5 5 5" />
      <path d="M4 15.5v3a2 2 0 002 2h12a2 2 0 002-2v-3" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  flask: (
    <>
      <path d="M9.5 3h5M10.5 3v6L4.8 18.4A1.7 1.7 0 006.3 21h11.4a1.7 1.7 0 001.5-2.6L13.5 9V3" />
      <path d="M7.5 15h9" />
    </>
  ),
  reset: (
    <>
      <path d="M3.5 12a8.5 8.5 0 102.6-6.1L3.5 8.5" />
      <path d="M3.5 3.5v5h5" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0116 0" />
    </>
  ),
  send: (
    <>
      <path d="M21 3L10.5 13.5" />
      <path d="M21 3l-6.5 18-4-7.5L3 9.5z" />
    </>
  ),
  qr: (
    <>
      <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1" />
      <rect x="14" y="3.5" width="6.5" height="6.5" rx="1" />
      <rect x="3.5" y="14" width="6.5" height="6.5" rx="1" />
      <path d="M14 14h2.5v2.5H14zM18 18h2.5v2.5H18zM14 20.5h1M20.5 14v1" />
    </>
  ),
} satisfies Record<string, ReactElement>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 'md', className }: { name: IconName; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return (
    <svg
      className={`icon icon--${size}${className ? ` ${className}` : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
