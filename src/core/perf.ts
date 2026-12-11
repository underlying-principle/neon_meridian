/**
 * Performance telemetry + dynamic resolution controller.
 * Measures real frame times (rAF cadence, not sim steps), tracks spikes > 33 ms,
 * draw calls / triangles from renderer.info, and scales resolution 100–55%.
 * The auto-regulator is armed only after the warm-up window (shaders compile
 * during the first 5–10 s — Playgama performance guide).
 */
export interface PerfFrameInfo {
  frameMs: number;
  cpuMs: number;
  fps: number;
  drawCalls: number;
  triangles: number;
  resScale: number;
}

const HISTOGRAM_BINS = 240;

export class PerfMonitor {
  /** Ring buffer of recent frame times in ms — allocation-free once warm. */
  private readonly ring = new Float32Array(HISTOGRAM_BINS);
  private ringHead = 0;
  private ringCount = 0;

  private emaFrameMs = 16.6;
  private emaCpuMs = 0;
  private slowMs = 16.6; // smoothed estimate for the regulator (more stable than raw ema)
  private accumSpikes = 0;

  /** Rolling 30 s aggregates for the PERF_REPORT / analytics. */
  readonly window = {
    avgFps: 0, p95FrameMs: 0, p99FrameMs: 0, worstFrameMs: 0, spike33Count: 0,
    avgDrawCalls: 0, avgCpuMs: 0,
  };
  private windowFrames = 0;
  private windowStart = 0;
  private readonly windowFrameTimes = new Float32Array(3600); // ~30s at 120Hz
  private windowCount = 0;

  resScale = 1;
  minResScale = 0.55;
  autoRegulate = true;
  /** Warm-up: seconds of graceful startup before the regulator may act. */
  warmupSeconds = 9;

  private lastInfoDraws = 0;
  private lastInfoTris = 0;

  /** Regulator discipline: one step at most every STEP_INTERVAL s. */
  private lastStepAt = -1e9;
  private overSince: number | null = null;
  private underSince: number | null = null;
  private static readonly STEP_INTERVAL = 2.0;
  private static readonly OVER_MS = 18.5;
  private static readonly UNDER_MS = 12.0;
  private static readonly OVER_HOLD = 1.0;
  private static readonly UNDER_HOLD = 4.0;

  onFrame(frameDtMs: number, cpuMs: number, drawCalls: number, triangles: number, elapsedSeconds: number): PerfFrameInfo {
    const fps = frameDtMs > 0 ? 1000 / frameDtMs : 0;
    this.emaFrameMs += (frameDtMs - this.emaFrameMs) * 0.08;
    this.emaCpuMs += (cpuMs - this.emaCpuMs) * 0.08;
    // Regulator signal: smoothed, weighted toward the slow tail.
    const slow = frameDtMs > 20 ? frameDtMs : 16.6 + (frameDtMs - 16.6) * 0.35;
    this.slowMs += (slow - this.slowMs) * 0.05;

    this.ring[this.ringHead] = frameDtMs;
    this.ringHead = (this.ringHead + 1) % HISTOGRAM_BINS;
    if (this.ringCount < HISTOGRAM_BINS) this.ringCount++;

    // 30 s window accumulation
    this.windowFrames++;
    if (this.windowCount < this.windowFrameTimes.length) {
      this.windowFrameTimes[this.windowCount++] = frameDtMs;
    }
    this.accumSpikes += frameDtMs > 33 ? 1 : 0;
    this.lastInfoDraws = drawCalls;
    this.lastInfoTris = triangles;

    if (this.windowStart === 0) this.windowStart = elapsedSeconds;
    if (elapsedSeconds - this.windowStart >= 30) {
      this.finalizeWindow();
    }

    this.maybeRegulate(elapsedSeconds);
    return {
      frameMs: frameDtMs, cpuMs, fps,
      drawCalls, triangles, resScale: this.resScale,
    };
  }

  private finalizeWindow(): void {
    const n = this.windowCount;
    if (n === 0) return;
    const times = Array.prototype.slice.call(this.windowFrameTimes, 0, n) as number[];
    times.sort((a, b) => a - b);
    const q = (p: number) => times[Math.min(n - 1, Math.floor(p * n))]!;
    this.window.p95FrameMs = q(0.95);
    this.window.p99FrameMs = q(0.99);
    this.window.worstFrameMs = times[n - 1]!;
    this.window.avgFps = 1000 / times.reduce((a, b) => a + b, 0) * n;
    this.window.avgFps = 1000 / (times.reduce((a, b) => a + b, 0) / n);
    this.window.spike33Count = times.reduce((a, b) => a + (b > 33 ? 1 : 0), 0);
    this.window.avgDrawCalls = this.lastInfoDraws;
    this.window.avgCpuMs = this.emaCpuMs;
    this.windowCount = 0;
    this.windowStart = 0;
  }

  private maybeRegulate(elapsedSeconds: number): void {
    if (!this.autoRegulate || elapsedSeconds < this.warmupSeconds) return;
    // Hysteresis + rate limit. Each step used to resize the canvas drawing
    // buffer, which recreates the ANGLE/D3D11 swapchain and flashes the screen
    // black — so steps must be rare, sustained, and never flap. (The canvas is
    // no longer resized by the regulator at all — only the composer's internal
    // render targets — but the same discipline keeps the scale stable.)
    const over = this.slowMs > PerfMonitor.OVER_MS;
    const under = this.slowMs < PerfMonitor.UNDER_MS && this.emaCpuMs < 11;
    if (over) { this.overSince ??= elapsedSeconds; this.underSince = null; }
    else if (under) { this.underSince ??= elapsedSeconds; this.overSince = null; }
    else { this.overSince = null; this.underSince = null; }

    if (elapsedSeconds - this.lastStepAt < PerfMonitor.STEP_INTERVAL) return;
    if (
      over && this.resScale > this.minResScale
      && this.overSince !== null && elapsedSeconds - this.overSince > PerfMonitor.OVER_HOLD
    ) {
      this.resScale = Math.max(this.minResScale, this.resScale - 0.07);
      this.lastStepAt = elapsedSeconds;
      this.overSince = null;
      this.slowMs = 16.6;
    } else if (
      under && this.resScale < 1
      && this.underSince !== null && elapsedSeconds - this.underSince > PerfMonitor.UNDER_HOLD
    ) {
      this.resScale = Math.min(1, this.resScale + 0.03);
      this.lastStepAt = elapsedSeconds;
      this.underSince = null;
      this.slowMs = 16.6;
    }
  }

  get emaFps(): number { return this.emaFrameMs > 0 ? 1000 / this.emaFrameMs : 0; }
  get currentCpuMs(): number { return this.emaCpuMs; }
  /** Regulator signal exposed for QA harnesses. */
  get slowEma(): number { return this.slowMs; }
  get drawCalls(): number { return this.lastInfoDraws; }
  get triangles(): number { return this.lastInfoTris; }
}
