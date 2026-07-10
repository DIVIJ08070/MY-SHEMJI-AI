// Styles for the injected AI UI (chat window + insight/summary bubble) — DESIGN §1 tokens (light +
// dark), §5.4/§5.5/§5.11 component states, §7.2 focus recipe, §8 reduced-motion. Injected ONCE into
// the closed Shadow root, so it only affects Momo's panels and never leaks to (or inherits from)
// the host page. All lengths are `px` (rem is unsafe in a shadow root — DESIGN §1.0). The full
// token set is scoped on `.momo-ai-root` so the panels are self-contained (they don't depend on the
// T6 overlay's partial token block).

const STYLE_ID = 'momo-ai-style';

const AI_CSS = `
.momo-ai-root {
  /* Surfaces + text (DESIGN §1.1 light) */
  --momo-surface:#FFFFFF; --momo-surface-sunken:#F1F3F6; --momo-surface-raised:#FFFFFF;
  --momo-border:#E4E7EC; --momo-border-strong:#CDD2DB;
  --momo-text:#1F2430; --momo-text-secondary:#5A6172; --momo-text-tertiary:#8A91A0;
  --momo-text-on-accent:#FFFFFF;
  --momo-primary:#C7431F; --momo-primary-hover:#B03A19; --momo-primary-active:#9E3316;
  --momo-accent:#E85833; --momo-accent-weak:#FFE1D4; --momo-accent-weak-2:#FFF3EE;
  --momo-success:#157F4C; --momo-success-weak:#E6F6EE;
  --momo-warning:#8A5300; --momo-warning-fill:#E7A130; --momo-warning-weak:#FBF0DA;
  --momo-danger:#B7281F; --momo-danger-weak:#FCE7E6;
  --momo-focus:#2563EB;
  --momo-scrim:rgba(16,20,30,.45);
  --shadow-xl:0 16px 48px rgba(16,20,30,.24), 0 6px 12px rgba(16,20,30,.12);
  --dur-fast:120ms; --dur-enter:220ms; --dur-coach:300ms; --ease-out:cubic-bezier(.2,.8,.2,1);
  --hairline: transparent;

  position:absolute; inset:0; pointer-events:none; z-index:var(--z-panel,30);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,"Apple Color Emoji","Segoe UI Emoji",sans-serif;
  font-size:14px; line-height:1.45; color:var(--momo-text);
}
@media (prefers-color-scheme: dark) {
  .momo-ai-root {
    --momo-surface:#1B1E27; --momo-surface-sunken:#232733; --momo-surface-raised:#232733;
    --momo-border:#2E323E; --momo-border-strong:#3C4150;
    --momo-text:#EEF0F4; --momo-text-secondary:#AEB4C2; --momo-text-tertiary:#7E8697;
    --momo-primary:#C7431F; --momo-primary-hover:#BE3E1C; --momo-primary-active:#B03A19;
    --momo-accent:#FB9B74; --momo-accent-weak:#3A2419; --momo-accent-weak-2:#241812;
    --momo-success:#4ED08A; --momo-success-weak:#172C22;
    --momo-warning:#F0B24A; --momo-warning-fill:#E7A130; --momo-warning-weak:#2C2413;
    --momo-danger:#FF6B62; --momo-danger-weak:#2E1917;
    --momo-focus:#7AA2FF;
    --momo-scrim:rgba(6,8,12,.60);
    --shadow-xl:0 16px 48px rgba(0,0,0,.55), 0 6px 12px rgba(0,0,0,.4);
    --hairline: rgba(255,255,255,.06);
  }
}
.momo-ai-root *, .momo-ai-root *::before, .momo-ai-root *::after { box-sizing:border-box; }

/* ── Panel shell ─────────────────────────────────────────────────────────── */
.momo-panel {
  position:fixed; pointer-events:auto; z-index:var(--z-panel,30);
  background:var(--momo-surface); color:var(--momo-text);
  box-shadow:var(--shadow-xl); border:1px solid var(--hairline);
  animation:momo-enter var(--dur-enter) var(--ease-out);
}
@keyframes momo-enter { from { opacity:0; transform:translateY(6px) scale(.98); } to { opacity:1; transform:none; } }

/* ── Chat window (DESIGN §5.4) ───────────────────────────────────────────── */
.momo-chat {
  display:flex; flex-direction:column; overflow:hidden;
  width:min(340px, 100vw - 24px); height:min(60vh, 460px);
  border-radius:18px;
}
.momo-chat__header {
  display:flex; align-items:center; gap:8px; height:44px; padding:0 8px 0 12px;
  border-bottom:1px solid var(--momo-border); flex:none;
}
.momo-avatar {
  width:24px; height:24px; border-radius:50%; flex:none;
  background:var(--momo-accent-weak); color:var(--momo-primary);
  display:flex; align-items:center; justify-content:center; font-size:14px;
}
@media (prefers-color-scheme: dark) { .momo-avatar { color:var(--momo-accent); } }
.momo-chat__names { display:flex; flex-direction:column; min-width:0; }
.momo-chat__title { font-size:16px; line-height:20px; font-weight:600; }
.momo-chat__status { font-size:12px; line-height:14px; color:var(--momo-text-secondary); }
.momo-spacer { flex:1 1 auto; }

.momo-iconbtn {
  display:inline-flex; align-items:center; justify-content:center;
  width:32px; height:32px; min-width:32px; padding:0; border:0; border-radius:10px;
  background:transparent; color:var(--momo-text-secondary); cursor:pointer;
  transition:background var(--dur-fast), color var(--dur-fast);
}
.momo-iconbtn:hover { background:var(--momo-surface-sunken); color:var(--momo-text); }
.momo-iconbtn:active { transform:scale(.96); }
.momo-iconbtn svg { width:18px; height:18px; }

.momo-chat__list {
  flex:1 1 auto; overflow-y:auto; padding:12px; display:flex; flex-direction:column; gap:8px;
  scroll-behavior:smooth;
}
.momo-msg {
  max-width:85%; padding:8px 12px; border-radius:14px; font-size:14px; line-height:20px;
  white-space:pre-wrap; overflow-wrap:anywhere;
}
.momo-msg--assistant { align-self:flex-start; background:var(--momo-surface-sunken); color:var(--momo-text); border-bottom-left-radius:4px; }
.momo-msg--user { align-self:flex-end; background:var(--momo-accent-weak); color:var(--momo-text); border-bottom-right-radius:4px; }
@media (prefers-color-scheme: dark) { .momo-msg--user { color:var(--momo-text); } }
.momo-msg__quote {
  border-left:3px solid var(--momo-accent); padding-left:8px; margin-bottom:6px;
  color:var(--momo-text-secondary); font-size:13px; line-height:18px;
}
.momo-msg__quote-label { font-weight:600; color:var(--momo-text); }

.momo-caret {
  display:inline-block; width:2px; height:16px; margin-left:1px; vertical-align:-3px;
  background:var(--momo-accent); animation:momo-blink 1s steps(1) infinite;
}
@keyframes momo-blink { 50% { opacity:0; } }
.momo-typing { display:inline-flex; gap:4px; align-items:center; padding:2px 0; }
.momo-typing span {
  width:6px; height:6px; border-radius:50%; background:var(--momo-text-tertiary);
  animation:momo-dot 1.2s ease-in-out infinite;
}
.momo-typing span:nth-child(2) { animation-delay:.2s; }
.momo-typing span:nth-child(3) { animation-delay:.4s; }
@keyframes momo-dot { 0%,60%,100% { opacity:.35; } 30% { opacity:1; } }

.momo-chips { display:flex; flex-wrap:wrap; gap:6px; padding:0 12px 8px; }
.momo-chip {
  display:inline-flex; align-items:center; gap:6px; padding:6px 10px; border-radius:999px;
  border:1px solid var(--momo-border-strong); background:var(--momo-surface);
  color:var(--momo-text); font-size:13px; line-height:18px; font-weight:500; cursor:pointer;
  transition:background var(--dur-fast);
}
.momo-chip:hover { background:var(--momo-surface-sunken); }
.momo-chip svg { width:16px; height:16px; }

/* Quota banner (DESIGN §5.11) */
.momo-quota {
  display:flex; align-items:center; gap:6px; padding:8px 12px; font-size:12px; line-height:16px;
  background:var(--momo-warning-weak); color:var(--momo-warning); border-top:1px solid var(--momo-border);
}
@media (prefers-color-scheme: dark) { .momo-quota { color:var(--momo-warning); } }
.momo-quota svg { width:16px; height:16px; flex:none; }

/* Inline degraded block (out-of-quota / privacy / proxy — graceful, self-contained; T10 owns the
   full DegradedBubble, this keeps chat functional when AI is off) */
.momo-degraded {
  margin:12px; padding:12px 14px; border-radius:10px; background:var(--momo-surface-sunken);
  border-left:4px solid var(--momo-warning-fill); display:flex; flex-direction:column; gap:6px;
}
.momo-degraded--privacy { border-left-color:var(--momo-text-secondary); }
.momo-degraded--proxy { border-left-color:var(--momo-danger); }
.momo-degraded__title { font-size:14px; line-height:20px; font-weight:600; display:flex; gap:8px; align-items:center; }
.momo-degraded__title svg { width:18px; height:18px; flex:none; }
.momo-degraded__body { font-size:12px; line-height:16px; color:var(--momo-text-secondary); }

.momo-chat__compose { display:flex; gap:8px; align-items:flex-end; padding:12px; border-top:1px solid var(--momo-border); flex:none; }
.momo-textarea {
  flex:1 1 auto; min-height:40px; max-height:96px; resize:none; overflow-y:auto;
  border:1px solid var(--momo-border-strong); border-radius:10px; padding:10px 12px;
  font:inherit; font-size:14px; line-height:20px; background:var(--momo-surface); color:var(--momo-text);
}
.momo-textarea::placeholder { color:var(--momo-text-tertiary); }
.momo-textarea:disabled { opacity:.6; cursor:not-allowed; }

/* ── Buttons (DESIGN §5.1) ───────────────────────────────────────────────── */
.momo-btn {
  display:inline-flex; align-items:center; justify-content:center; gap:8px;
  min-height:40px; padding:0 16px; border-radius:10px; border:1px solid transparent;
  font-size:14px; font-weight:600; line-height:20px; cursor:pointer;
  transition:background var(--dur-fast), box-shadow var(--dur-fast), color var(--dur-fast);
}
.momo-btn svg { width:18px; height:18px; }
.momo-btn:disabled { cursor:not-allowed; opacity:.85; }
.momo-btn--primary { background:var(--momo-primary); color:var(--momo-text-on-accent); }
.momo-btn--primary:hover:not(:disabled) { background:var(--momo-primary-hover); }
.momo-btn--primary:active:not(:disabled) { background:var(--momo-primary-active); transform:translateY(1px); }
.momo-btn--primary:disabled { background:var(--momo-border-strong); color:var(--momo-text-tertiary); }
.momo-btn--secondary { background:var(--momo-surface); border-color:var(--momo-border-strong); color:var(--momo-text); }
.momo-btn--secondary:hover:not(:disabled) { background:var(--momo-surface-sunken); }
.momo-btn--secondary:active:not(:disabled) { background:var(--momo-surface-sunken); transform:translateY(1px); }
.momo-btn--danger { background:var(--momo-surface); border-color:var(--momo-danger); color:var(--momo-danger); }
.momo-btn--danger:hover:not(:disabled) { background:var(--momo-danger-weak); }
.momo-btn--danger:active:not(:disabled) { background:var(--momo-danger-weak); transform:translateY(1px); }
.momo-btn--ghost { background:transparent; color:var(--momo-primary); min-height:32px; padding:0 8px; }
@media (prefers-color-scheme: dark) { .momo-btn--ghost { color:var(--momo-accent); } }
.momo-btn--ghost:hover:not(:disabled) { background:var(--momo-accent-weak-2); text-decoration:underline; }

.momo-send { width:40px; min-width:40px; height:40px; padding:0; flex:none; }

/* ── Insight / summary bubble (DESIGN §5.5) ──────────────────────────────── */
.momo-insight {
  display:flex; flex-direction:column; gap:12px; padding:16px; border-radius:18px;
  width:min(320px, 100vw - 24px); max-height:min(50vh, 360px); overflow-y:auto;
}
.momo-insight--summary { width:min(340px, 100vw - 24px); }
.momo-insight__head { display:flex; align-items:center; gap:8px; }
.momo-pill {
  display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px;
  font-size:13px; line-height:18px; font-weight:600;
}
.momo-pill svg { width:16px; height:16px; }
.momo-pill--keep { background:var(--momo-success-weak); color:var(--momo-success); }
.momo-pill--throw { background:var(--momo-danger-weak); color:var(--momo-danger); }
.momo-pill--unsure { background:var(--momo-surface-sunken); color:var(--momo-text-secondary); }
.momo-insight__title { font-size:16px; line-height:22px; font-weight:600; display:inline-flex; align-items:center; gap:6px; }
.momo-insight__title svg { width:18px; height:18px; }

.momo-analyzing { display:flex; align-items:center; gap:10px; }
.momo-analyzing__text { display:flex; flex-direction:column; }
.momo-analyzing__title { font-size:14px; line-height:20px; font-weight:600; }
.momo-analyzing__sub { font-size:12px; line-height:16px; color:var(--momo-text-secondary); }
.momo-spinner {
  width:16px; height:16px; flex:none; border-radius:50%;
  border:2px solid var(--momo-border-strong); border-top-color:var(--momo-accent);
  animation:momo-spin .8s linear infinite;
}
@keyframes momo-spin { to { transform:rotate(360deg); } }

.momo-insight__text { font-size:14px; line-height:20px; color:var(--momo-text); white-space:pre-wrap; overflow-wrap:anywhere; }
.momo-info {
  display:flex; gap:8px; align-items:flex-start; padding:8px 10px; border-radius:8px;
  background:var(--momo-warning-weak); color:var(--momo-text); font-size:13px; line-height:18px;
}
.momo-info svg { width:16px; height:16px; flex:none; margin-top:1px; color:var(--momo-warning-fill); }
.momo-insight__actions { display:flex; flex-wrap:wrap; gap:8px; }
.momo-insight__actions .momo-btn { min-height:40px; padding:0 12px; font-size:13px; }

.momo-error {
  display:flex; align-items:center; gap:8px; padding:8px 10px; border-radius:10px;
  background:var(--momo-danger-weak); color:var(--momo-text); font-size:13px; line-height:18px;
}
.momo-error svg { width:16px; height:16px; flex:none; color:var(--momo-danger); }

/* ── Focus-visible (DESIGN §7.2) ─────────────────────────────────────────── */
.momo-ai-root :where(button,[role="button"],a,input,textarea,[tabindex]):focus-visible {
  outline:2px solid var(--momo-focus); outline-offset:2px;
  box-shadow:0 0 0 4px color-mix(in srgb, var(--momo-focus) 35%, transparent);
  border-radius:inherit;
}

/* ── Compact: stack verdict buttons full-width (DESIGN §3.1/§5.5) ─────────── */
@media (max-width:375px) {
  .momo-insight__actions { flex-direction:column; }
  .momo-insight__actions .momo-btn { width:100%; }
}

/* ── Reduced motion / calm (DESIGN §8): opacity-only, static caret/spinner ── */
@media (prefers-reduced-motion: reduce) {
  .momo-panel { animation:none; }
  .momo-caret { animation:none; }
  .momo-typing span { animation:none; }
  .momo-spinner { animation:none; border-top-color:var(--momo-accent); }
  .momo-btn, .momo-iconbtn, .momo-chip { transition:none; }
  .momo-chat__list { scroll-behavior:auto; }
}
.momo-ai-root[data-reduced="true"] .momo-panel { animation:none; }
.momo-ai-root[data-reduced="true"] .momo-caret,
.momo-ai-root[data-reduced="true"] .momo-typing span,
.momo-ai-root[data-reduced="true"] .momo-spinner { animation:none; }
.momo-ai-root[data-reduced="true"] .momo-chat__list { scroll-behavior:auto; }

/* ── Standalone degraded / apology bubble (T10, DESIGN §5.9) ────────────────── */
/* One component, variant by reason: a docked speech bubble with a 4px left accent bar
   (colour by severity) + leading icon + title + body + optional action + close. Used
   standalone for the host-page-conflict auto-disable apology (never break the host page). */
.momo-degraded-dock {
  position:fixed; left:0; right:0; bottom:16px; z-index:var(--z-panel,30);
  display:flex; justify-content:center; pointer-events:none; padding:0 12px;
}
.momo-degraded-bubble {
  pointer-events:auto; width:min(300px, 100vw - 24px);
  background:var(--momo-surface); color:var(--momo-text);
  border-radius:18px; box-shadow:var(--shadow-xl); border:1px solid var(--hairline);
  border-left:4px solid var(--momo-warning-fill);
  padding:14px 16px; display:flex; gap:10px; align-items:flex-start;
  animation:momo-enter var(--dur-enter) var(--ease-out);
}
.momo-degraded-bubble--privacy { border-left-color:var(--momo-text-secondary); }
.momo-degraded-bubble--conflict { border-left-color:var(--momo-danger); }
.momo-degraded-bubble__icon { flex:none; width:24px; height:24px; color:var(--momo-warning-fill); margin-top:1px; }
.momo-degraded-bubble--privacy .momo-degraded-bubble__icon { color:var(--momo-text-secondary); }
.momo-degraded-bubble--conflict .momo-degraded-bubble__icon { color:var(--momo-danger); }
.momo-degraded-bubble__icon svg { width:24px; height:24px; }
.momo-degraded-bubble__body { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:4px; }
.momo-degraded-bubble__title { font-size:14px; line-height:20px; font-weight:600; }
.momo-degraded-bubble__text { font-size:12px; line-height:16px; color:var(--momo-text-secondary); }
.momo-degraded-bubble__actions { display:flex; gap:8px; margin-top:8px; flex-wrap:wrap; }
.momo-degraded-bubble__actions .momo-btn { min-height:36px; padding:0 12px; font-size:13px; }
.momo-degraded-bubble__close { flex:none; margin:-4px -4px 0 0; }

/* ── Onboarding coach-marks (T10, DESIGN §5.10) ─────────────────────────────── */
/* First-run 3-step tour (chat / analyze / throw). Scrim via the spotlight's outward
   box-shadow (cut-out around the mascot); a catcher captures click-out = Skip; the card
   is a focus-trapped modal. Top layer (z-coach). */
.momo-coach-root { position:absolute; inset:0; pointer-events:none; z-index:var(--z-coach,50); }
.momo-coach-catcher { position:fixed; inset:0; pointer-events:auto; background:transparent; z-index:var(--z-coach,50); border:0; margin:0; padding:0; }
.momo-coach-spotlight {
  position:fixed; border-radius:14px; pointer-events:none;
  box-shadow:0 0 0 9999px var(--momo-scrim); outline:2px solid var(--momo-accent); outline-offset:2px;
  z-index:calc(var(--z-coach,50) + 1);
  animation:momo-coach-pulse 1.5s ease-in-out infinite;
}
@keyframes momo-coach-pulse {
  0%,100% { outline-color:var(--momo-accent); }
  50% { outline-color:color-mix(in srgb, var(--momo-accent) 40%, transparent); }
}
.momo-coach-card {
  position:fixed; pointer-events:auto; z-index:calc(var(--z-coach,50) + 2);
  width:min(320px, 100vw - 32px);
  background:var(--momo-surface); color:var(--momo-text);
  border-radius:14px; box-shadow:var(--shadow-xl); border:1px solid var(--hairline);
  padding:16px 20px; display:flex; flex-direction:column; gap:12px;
  animation:momo-enter var(--dur-coach) var(--ease-out);
}
.momo-coach-card__head { display:flex; align-items:center; gap:8px; }
.momo-coach-badge {
  font-size:11px; line-height:14px; font-weight:600; letter-spacing:.02em;
  background:var(--momo-accent-weak); color:var(--momo-primary);
  border-radius:999px; padding:2px 8px;
}
@media (prefers-color-scheme: dark) { .momo-coach-badge { color:var(--momo-accent); } }
.momo-coach-card__title { font-size:16px; line-height:22px; font-weight:600; display:inline-flex; align-items:center; gap:6px; }
.momo-coach-card__title svg { width:18px; height:18px; color:var(--momo-accent); flex:none; }
.momo-coach-card__body { font-size:14px; line-height:20px; color:var(--momo-text); margin:0; }
.momo-coach-card__body strong { font-weight:600; }
.momo-coach-card__foot { display:flex; align-items:center; gap:12px; }
.momo-coach-dots { display:inline-flex; gap:6px; align-items:center; }
.momo-coach-dot { width:7px; height:7px; border-radius:50%; background:var(--momo-border-strong); }
.momo-coach-dot--on { background:var(--momo-accent); }

/* Reduced-motion / calm (DESIGN §8): opacity-only entrances, static spotlight ring. */
@media (prefers-reduced-motion: reduce) {
  .momo-coach-spotlight { animation:none; }
  .momo-coach-card, .momo-degraded-bubble { animation:none; }
}
.momo-ai-root[data-reduced="true"] .momo-coach-spotlight { animation:none; }
.momo-ai-root[data-reduced="true"] .momo-coach-card,
.momo-ai-root[data-reduced="true"] .momo-degraded-bubble { animation:none; }
`;

/** Inject the AI-UI stylesheet into the shadow root exactly once. */
export function injectAiStyles(root: ShadowRoot | Document): void {
  const host: ParentNode = root instanceof Document ? root.head : root;
  if (!host || (host as ParentNode).querySelector?.(`#${STYLE_ID}`)) return;
  const doc = root instanceof Document ? root : (root.ownerDocument ?? document);
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = AI_CSS;
  host.appendChild(style);
}
