/**
 * Fixed-timestep driver: simulation runs at a constant rate (120 Hz) regardless of the
 * display, and rendering interpolates between the last two simulation states.
 * Allocation-free: no objects are created inside the frame loop.
 */
export interface FixedStepHooks {
  /** Advance simulation exactly `dt` seconds. Called 1..maxSteps times per frame. */
  step(dt: number, stepIndex: number): void;
  /** Render with interpolation factor alpha in [0,1) between previous and current sim state. */
  render(alpha: number, frameDt: number): void;
  /** True while the platform pause / ad / hidden-tab hold is active — loop idles without stepping. */
  isPaused(): boolean;
}

const MAX_FRAME_DT = 0.25; // clamp huge hitches (tab switch, debugger) — no spiral of death
const MAX_STEPS_PER_FRAME = 5;

export class FixedStepLoop {
  readonly hz: number;
  private readonly dt: number;
  private readonly hooks: FixedStepHooks;
  private acc = 0;
  private last = 0;
  private stepIndex = 0;
  private running = false;
  private rafId = 0;

  /** Warm-up grace: dynamic resolution may not react in the first seconds (Playgama guide). */
  framesSinceStart = 0;

  constructor(hz: number, hooks: FixedStepHooks) {
    this.hz = hz;
    this.dt = 1 / hz;
    this.hooks = hooks;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.acc = 0;
    this.last = performance.now();
    const tick = (now: number) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(tick);
      this.frame(now);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  private frame(now: number): void {
    this.framesSinceStart++;
    let frameDt = (now - this.last) / 1000;
    this.last = now;
    if (frameDt > MAX_FRAME_DT) frameDt = MAX_FRAME_DT;
    if (frameDt <= 0) frameDt = this.dt; // rAF double-fire guard

    if (this.hooks.isPaused()) {
      // Platform pause: stop the loop entirely (no sim, no render burn) but stay resumable.
      this.acc = 0;
      return;
    }

    this.acc += frameDt;
    let steps = 0;
    while (this.acc >= this.dt && steps < MAX_STEPS_PER_FRAME) {
      this.hooks.step(this.dt, this.stepIndex++);
      this.acc -= this.dt;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME && this.acc > this.dt) {
      // Dropped too far behind — discard the backlog instead of catching up forever.
      this.acc = 0;
    }
    const alpha = this.acc / this.dt;
    this.hooks.render(alpha, frameDt);
  }
}
