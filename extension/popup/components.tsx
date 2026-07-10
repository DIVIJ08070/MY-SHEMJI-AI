// Reusable popup controls implementing the DESIGN §5 component states
// (default/hover/focus/active/disabled/loading/empty). Styling lives in popup.css; these own
// structure + a11y (roles, aria-checked, keyboard) per DESIGN §7.4/§7.5.
import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren, JSX } from 'preact';
import { CheckIcon, MinusIcon, PlusIcon } from './icons';
import type { GalleryChar, ProxyStatus } from './api';

// ── Toggle switch (§5.2) ────────────────────────────────────────────────────
export function Toggle({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      class="momo-switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
    />
  );
}

// ── Segmented control (§5.3) — role=radiogroup, arrow-key roving ────────────
export interface SegOption<T extends string | number> {
  value: T;
  label: string;
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T;
  options: SegOption<T>[];
  onChange: (next: T) => void;
  disabled?: boolean;
}) {
  const idx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );

  function onKeyDown(e: KeyboardEvent) {
    if (disabled) return;
    let next = idx;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % options.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      next = (idx - 1 + options.length) % options.length;
    else return;
    e.preventDefault();
    onChange(options[next].value);
  }

  return (
    <div class="seg-field">
      <span class="lbl t-label">{label}</span>
      <div class="seg" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              class="seg-btn"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              onClick={() => !disabled && onChange(o.value)}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Row scaffold: label + optional helper on the left, control on the right ──
export function ControlRow({
  label,
  helper,
  children,
  disabled = false,
}: {
  label: string;
  helper?: string;
  children: ComponentChildren;
  disabled?: boolean;
}) {
  return (
    <div class={`row between${disabled ? ' dimmed' : ''}`}>
      <div class="stack grow">
        <span class="t-body-strong">{label}</span>
        {helper ? <span class="t-caption muted">{helper}</span> : null}
      </div>
      {children}
    </div>
  );
}

// ── Quota meter (§5.11 / §5.13.3) ───────────────────────────────────────────
export function QuotaMeter({ used, limit, remaining }: { used: number; limit: number; remaining: number }) {
  const pct = limit > 0 ? Math.max(0, Math.min(100, (remaining / limit) * 100)) : 0;
  const tone = remaining <= 0 ? 'zero' : remaining <= limit * 0.25 ? 'low' : 'ok';
  return (
    <div
      class="meter-track"
      role="progressbar"
      aria-label="AI messages remaining today"
      aria-valuenow={used}
      aria-valuemin={0}
      aria-valuemax={limit}
    >
      <div class={`meter-fill ${tone}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

// ── Editable daily-limit stepper (§5.13.3) ──────────────────────────────────
export function Stepper({
  value,
  min,
  max,
  onCommit,
  disabled = false,
}: {
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const clamp = (n: number) => Math.max(min, Math.min(max, Math.floor(n)));
  const commit = (n: number) => {
    if (disabled) return;
    const c = clamp(Number.isFinite(n) ? n : value);
    setDraft(String(c));
    onCommit(c);
  };

  return (
    <div class="stepper">
      <button
        type="button"
        class="icon-btn"
        aria-label="Decrease daily limit"
        disabled={disabled || value <= min}
        onClick={() => commit(value - 1)}
      >
        <MinusIcon size={16} />
      </button>
      <input
        type="number"
        inputMode="numeric"
        class="t-mono"
        aria-label="Daily AI message limit"
        min={min}
        max={max}
        value={draft}
        disabled={disabled}
        onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
        onBlur={() => commit(Number(draft))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <button
        type="button"
        class="icon-btn"
        aria-label="Increase daily limit"
        disabled={disabled || value >= max}
        onClick={() => commit(value + 1)}
      >
        <PlusIcon size={16} />
      </button>
    </div>
  );
}

// ── Proxy status pill (§5.13.1 / §5.13.7) — dot + icon + text (never colour-only) ──
export function StatusRow({
  status,
  checking,
  Icon,
}: {
  status: ProxyStatus;
  checking: boolean;
  Icon: (props: { size?: number }) => JSX.Element;
}) {
  const label =
    status === 'connected' ? 'Connected' : status === 'no-ai' ? 'No AI' : 'Offline';
  const cls = checking ? 'checking' : status;
  return (
    <span class={`status ${cls} t-caption`}>
      <span class="dot" />
      {!checking ? <Icon size={14} /> : null}
      <span>{checking ? 'Checking…' : label}</span>
    </span>
  );
}

// ── Character card with animated walk preview (§5.13.4) ─────────────────────
export function CharacterCard({
  char,
  selected,
  reducedMotion,
  onSelect,
}: {
  char: GalleryChar;
  selected: boolean;
  reducedMotion: boolean;
  onSelect: () => void;
}) {
  const [hover, setHover] = useState(false);
  const [frame, setFrame] = useState(0);
  const animate = !reducedMotion && (hover || selected) && char.walkUrls.length > 1;

  // Preload walk frames once so the animation doesn't flicker.
  useEffect(() => {
    for (const u of char.walkUrls) {
      const img = new Image();
      img.src = u;
    }
  }, [char.walkUrls]);

  useEffect(() => {
    if (!animate) {
      setFrame(0);
      return;
    }
    const id = setInterval(() => setFrame((f) => (f + 1) % char.walkUrls.length), 90);
    return () => clearInterval(id);
  }, [animate, char.walkUrls.length]);

  const src = animate ? char.walkUrls[frame] : char.previewUrl;

  return (
    <button
      type="button"
      role="radio"
      class="char-card"
      aria-checked={selected}
      aria-label={`Character: ${char.name}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      onClick={onSelect}
    >
      {src ? <img class="preview" src={src} alt="" draggable={false} /> : <div class="preview" />}
      <span class="cname t-label truncate">{char.name}</span>
      {selected ? (
        <span class="check" aria-hidden="true">
          <CheckIcon size={12} />
        </span>
      ) : null}
    </button>
  );
}

// ── Card + section shells ───────────────────────────────────────────────────
export function Card({
  children,
  className = '',
}: {
  children: ComponentChildren;
  className?: string;
}) {
  return <section class={`card ${className}`}>{children}</section>;
}

export function SectionLabel({ children }: { children: ComponentChildren }) {
  return <div class="card-header t-micro">{children}</div>;
}

// ── Loading skeleton (§5.13 states) ─────────────────────────────────────────
export function Skeleton() {
  return (
    <div class="momo-column" aria-busy="true" aria-label="Loading Momo settings">
      {[0, 1, 2, 3].map((i) => (
        <div class="card" key={i}>
          <div class="skel skel-line" style={{ width: '55%' }} />
          <div class="skel skel-line" style={{ width: '90%' }} />
          <div class="skel skel-line" style={{ width: '70%' }} />
        </div>
      ))}
    </div>
  );
}
