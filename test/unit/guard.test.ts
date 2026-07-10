import { describe, it, expect, beforeEach } from 'vitest';
import {
  checkGuard,
  isOwnUi,
  type GuardEnv,
  type GuardRect,
  FIXED_NAV_MIN_WIDTH_RATIO,
  TOO_BIG_AREA_RATIO,
} from '../../extension/content/picker/guard';

// Guard-list suite (SPEC §9 FR-E4, §13). The guard's layout access is injected via `GuardEnv`, so
// the decision logic is tested deterministically off-browser (jsdom returns zeros for
// getBoundingClientRect / '' for computed position). Asserts: html/body/head, own-UI, a critical
// fixed top-nav, and an oversized container are all REFUSED — and an ordinary div is ALLOWED.

const VW = 1280;
const VH = 800;

function rect(partial: Partial<GuardRect>): GuardRect {
  const top = partial.top ?? 0;
  const left = partial.left ?? 0;
  const width = partial.width ?? 0;
  const height = partial.height ?? 0;
  return {
    top,
    left,
    width,
    height,
    right: partial.right ?? left + width,
    bottom: partial.bottom ?? top + height,
  };
}

/** Build a `GuardEnv` that reports a fixed rect + position for the tested element. */
function env(r: GuardRect, position = 'static'): GuardEnv {
  return {
    rect: () => r,
    position: () => position,
    viewport: () => ({ vw: VW, vh: VH }),
  };
}

function el(html: string): Element {
  document.body.innerHTML = html;
  return document.body.firstElementChild as Element;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('checkGuard — document roots', () => {
  it('refuses <html>, <body>, <head>', () => {
    for (const tag of ['html', 'body', 'head'] as const) {
      const node = document.documentElement.ownerDocument.createElement(tag);
      const res = checkGuard(node, env(rect({ width: 100, height: 40 })));
      expect(res.throwable).toBe(false);
      expect(res.reason).toBe('root');
    }
  });
});

describe('checkGuard — own UI', () => {
  it('refuses the overlay host and anything inside it', () => {
    const host = el('<div data-momo-overlay><span id="inner">x</span></div>');
    expect(isOwnUi(host)).toBe(true);
    expect(checkGuard(host, env(rect({ width: 50, height: 50 }))).reason).toBe('own-ui');
    const inner = document.getElementById('inner')!;
    expect(checkGuard(inner, env(rect({ width: 10, height: 10 }))).reason).toBe('own-ui');
  });
});

describe('checkGuard — critical fixed nav', () => {
  const fullWidth = rect({ top: 0, left: 0, width: VW, height: 56 });

  it('refuses a fixed full-width top <nav>', () => {
    const nav = el('<nav>site</nav>');
    const res = checkGuard(nav, env(fullWidth, 'fixed'));
    expect(res.throwable).toBe(false);
    expect(res.reason).toBe('fixed-nav');
  });

  it('refuses a sticky role="banner" that covers the top', () => {
    const header = el('<div role="banner">brand</div>');
    expect(checkGuard(header, env(fullWidth, 'sticky')).reason).toBe('fixed-nav');
  });

  it('ALLOWS a fixed nav that is narrow (< 60% width)', () => {
    const nav = el('<nav>mini</nav>');
    const narrow = rect({ top: 0, left: 0, width: VW * (FIXED_NAV_MIN_WIDTH_RATIO - 0.1), height: 56 });
    expect(checkGuard(nav, env(narrow, 'fixed')).throwable).toBe(true);
  });

  it('ALLOWS a fixed nav that is not at the top edge', () => {
    const nav = el('<nav>lower</nav>');
    const lower = rect({ top: 200, left: 0, width: VW, height: 56 });
    expect(checkGuard(nav, env(lower, 'fixed')).throwable).toBe(true);
  });

  it('ALLOWS a full-width top bar that is NOT nav/banner (a hero, say)', () => {
    const hero = el('<div>hero</div>');
    // Full width + top, but small height so it is not "too big", and not a nav/banner role.
    const bar = rect({ top: 0, left: 0, width: VW, height: 56 });
    expect(checkGuard(hero, env(bar, 'fixed')).throwable).toBe(true);
  });
});

describe('checkGuard — too-big container', () => {
  it('refuses an element covering ≥85% of the viewport area', () => {
    const shell = el('<main>page</main>');
    const big = rect({ top: 0, left: 0, width: VW, height: VH * (TOO_BIG_AREA_RATIO + 0.05) });
    const res = checkGuard(shell, env(big));
    expect(res.throwable).toBe(false);
    expect(res.reason).toBe('too-big');
    expect(res.message).toMatch(/too big/i);
  });
});

describe('checkGuard — ordinary elements are throwable', () => {
  it('allows a normal ad-like div', () => {
    const ad = el('<div id="ad-banner">70% OFF</div>');
    const res = checkGuard(ad, env(rect({ top: 300, left: 40, width: 300, height: 120 })));
    expect(res.throwable).toBe(true);
    expect(res.reason).toBeUndefined();
  });

  it('allows a figure/chart in the content flow', () => {
    const fig = el('<figure><canvas></canvas></figure>');
    expect(checkGuard(fig, env(rect({ top: 400, left: 100, width: 480, height: 240 }))).throwable).toBe(
      true,
    );
  });
});
