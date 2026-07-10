// Canvas frame renderer (SPEC §8). The mascot is a `<canvas width=128 height=128>`; the
// current frame is painted with `ctx.drawImage(bitmap, 0, 0)` and — critically — **re-drawn
// only when the frame changes**, not every rAF tick. The renderer guards this itself by
// comparing bitmap identity, so callers may call `paint()` every frame cheaply.
//
// Movement is NEVER done here (that's a CSS transform in `mascot.ts`); the renderer only ever
// touches the pixel buffer, so an idle mascot holding one frame costs zero draw calls.

export class MascotRenderer {
  private readonly ctx: CanvasRenderingContext2D | null;
  private last: ImageBitmap | null = null;

  constructor(
    public readonly canvas: HTMLCanvasElement,
    private readonly frameW: number,
    private readonly frameH: number,
  ) {
    // The drawing buffer stays at native frame size (128²); display size is set in CSS so the
    // GPU scales the small buffer — cheaper than a large canvas.
    canvas.width = frameW;
    canvas.height = frameH;
    this.ctx = canvas.getContext('2d');
  }

  /** Draw `bitmap` iff it differs from the last painted frame. Returns true when it repainted. */
  paint(bitmap: ImageBitmap | null | undefined): boolean {
    if (!bitmap || bitmap === this.last) return false;
    this.last = bitmap;
    if (!this.ctx) return false; // no 2d context (e.g. jsdom) — track frame, skip pixels
    this.ctx.clearRect(0, 0, this.frameW, this.frameH);
    try {
      this.ctx.drawImage(bitmap as CanvasImageSource, 0, 0);
    } catch {
      /* non-drawable bitmap (test stub) — ignore */
    }
    return true;
  }

  /** Force the next `paint()` to repaint even with the same bitmap (e.g. after a resize). */
  invalidate(): void {
    this.last = null;
  }
}
