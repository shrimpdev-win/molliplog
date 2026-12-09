/** Draws the pose for the elapsed time and returns ms until it changes, or false when it will not change by itself. */
type Draw = (elapsed: number, moving: boolean) => number | false;
interface Entry { element: HTMLElement; draw: Draw; visible: boolean; startedAt: number; due: number | null }

/**
 * One timer for every visible character. It sleeps until the earliest frame change instead of
 * waking on every display frame, so an 8fps sprite costs 8 wake-ups a second, not 60.
 */
export class CharacterClock {
  private entries = new Set<Entry>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wakeAt = Infinity;
  private media: MediaQueryList | null = null;
  private observer: IntersectionObserver | null = null;
  private nativeVisible = true;

  private moving() { return !document.hidden && !this.media?.matches && this.nativeVisible; }
  private paint(entry: Entry, now: number, restart: boolean) {
    const moving = entry.visible && this.moving();
    if (restart) { entry.startedAt = now; entry.element.dataset.motion = moving ? 'on' : 'off'; }
    const next = entry.draw(moving ? Math.max(0, now - entry.startedAt) : 0, moving);
    entry.due = moving && next !== false ? now + Math.max(1, next) : null;
  }
  private schedule() {
    let due = Infinity;
    for (const entry of this.entries) if (entry.due !== null && entry.due < due) due = entry.due;
    if (due === this.wakeAt && this.timer !== null) return;
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.wakeAt = due;
    if (due !== Infinity) this.timer = setTimeout(this.tick, Math.max(0, due - performance.now()));
  }
  private tick = () => {
    this.timer = null; this.wakeAt = Infinity;
    if (!this.moving()) { this.refresh(); return; }
    const now = performance.now();
    for (const entry of this.entries) if (entry.due !== null && entry.due <= now) this.paint(entry, now, false);
    this.schedule();
  };
  private refresh = () => {
    const now = performance.now();
    for (const entry of this.entries) this.paint(entry, now, true);
    this.schedule();
  };

  setNativeVisible(visible: boolean) {
    if (visible === this.nativeVisible) return;
    this.nativeVisible = visible;
    if (this.entries.size) this.refresh();
  }

  subscribe(element: HTMLElement, draw: Draw): () => void {
    if (!this.entries.size) {
      this.media = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.media.addEventListener('change', this.refresh);
      document.addEventListener('visibilitychange', this.refresh);
      if (typeof IntersectionObserver !== 'undefined') {
        this.observer = new IntersectionObserver((observations) => {
          const now = performance.now();
          for (const observation of observations) {
            const entry = [...this.entries].find((item) => item.element === observation.target);
            if (!entry || entry.visible === observation.isIntersecting) continue;
            entry.visible = observation.isIntersecting;
            this.paint(entry, now, true);
          }
          this.schedule();
        });
      }
    }
    const entry: Entry = { element, draw, visible: !this.observer, startedAt: 0, due: null };
    this.entries.add(entry);
    this.paint(entry, performance.now(), true);
    this.observer?.observe(element);
    this.schedule();
    return () => {
      this.entries.delete(entry);
      this.observer?.unobserve(element);
      this.schedule();
      if (!this.entries.size) {
        this.observer?.disconnect(); this.observer = null;
        this.media?.removeEventListener('change', this.refresh); this.media = null;
        document.removeEventListener('visibilitychange', this.refresh);
      }
    };
  }
}

export const characterClock = new CharacterClock();
