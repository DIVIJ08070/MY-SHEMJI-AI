// Inline SVG icon set (DESIGN §1.8): single line set, 1.75px stroke, currentColor fill so
// icons inherit token colours. No remote/icon-font (CSP). Every semantic colour in the popup
// is paired with one of these + a text label (§7.3 — colour never the only channel).
import type { JSX } from 'preact';

type IconProps = JSX.SVGAttributes<SVGSVGElement> & { size?: number };

function svg(path: JSX.Element, extra?: Partial<IconProps>) {
  return function Icon({ size = 20, ...rest }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width={1.75}
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        {...extra}
        {...rest}
      >
        {path}
      </svg>
    );
  };
}

/** Momo mascot mark for the header wordmark (§5.13.1) — a filled peach cat-blob, DESIGN §1.9
 *  palette. Inline SVG (no PNG asset path that the bundler might relocate), CSP-safe. */
export function MomoMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 5.5 8 9M18 5.5 16 9" stroke="#b26b44" stroke-width="1.5" stroke-linecap="round" fill="none" />
      <path
        d="M5.2 3.5 8 8h8l2.8-4.5-1.2 4A6.8 6.8 0 0 1 19 13c0 4-3.1 7-7 7s-7-3-7-7a6.8 6.8 0 0 1 1.4-2.5Z"
        fill="#ffc59e"
        stroke="#b26b44"
        stroke-width="1"
        stroke-linejoin="round"
      />
      <ellipse cx="8.6" cy="15.5" rx="1.4" ry="1" fill="#ff9e8a" opacity="0.55" />
      <ellipse cx="15.4" cy="15.5" rx="1.4" ry="1" fill="#ff9e8a" opacity="0.55" />
      <circle cx="9.6" cy="13" r="1.05" fill="#2b2320" />
      <circle cx="14.4" cy="13" r="1.05" fill="#2b2320" />
      <circle cx="9.9" cy="12.7" r="0.3" fill="#fff" />
      <circle cx="14.7" cy="12.7" r="0.3" fill="#fff" />
      <path d="M11 15q1 0.8 2 0" stroke="#7a4a33" stroke-width="0.9" fill="none" stroke-linecap="round" />
    </svg>
  );
}

export const CheckIcon = svg(<polyline points="20 6 9 17 4 12" />);
export const AlertIcon = svg(
  <>
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </>,
);
export const XCircleIcon = svg(
  <>
    <circle cx="12" cy="12" r="9" />
    <line x1="15" y1="9" x2="9" y2="15" />
    <line x1="9" y1="9" x2="15" y2="15" />
  </>,
);
export const LockIcon = svg(
  <>
    <rect x="4" y="10" width="16" height="11" rx="2" />
    <path d="M8 10V7a4 4 0 0 1 8 0v3" />
  </>,
);
export const PlugIcon = svg(
  <>
    <path d="M12 22v-5" />
    <path d="M9 8V2" />
    <path d="M15 8V2" />
    <path d="M18 8v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8Z" />
  </>,
);
export const GaugeIcon = svg(
  <>
    <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
    <path d="m13.4 10.6 3.6-3.6" />
    <path d="M4 20a9 9 0 1 1 16 0" />
  </>,
);
export const RestoreIcon = svg(
  <>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </>,
);
export const GearIcon = svg(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </>,
);
export const GridIcon = svg(
  <>
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" />
  </>,
);
export const MinusIcon = svg(<line x1="5" y1="12" x2="19" y2="12" />);
export const PlusIcon = svg(
  <>
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </>,
);
export const SlidersIcon = svg(
  <>
    <line x1="4" y1="21" x2="4" y2="14" />
    <line x1="4" y1="10" x2="4" y2="3" />
    <line x1="12" y1="21" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12" y2="3" />
    <line x1="20" y1="21" x2="20" y2="16" />
    <line x1="20" y1="12" x2="20" y2="3" />
    <line x1="1" y1="14" x2="7" y2="14" />
    <line x1="9" y1="8" x2="15" y2="8" />
    <line x1="17" y1="16" x2="23" y2="16" />
  </>,
);
