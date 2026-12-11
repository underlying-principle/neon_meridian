/**
 * Playgama Bridge wrapper — the only file that talks to the SDK directly.
 *
 * Required steps implemented here (see SDK docs "Required steps"):
 *  - initialize() awaited before anything else loads
 *  - language read from bridge.platform.language (never navigator.language)
 *  - all persistence through bridge.storage (never localStorage)
 *  - isAudioEnabled checked at startup + AUDIO_STATE_CHANGED / PAUSE_STATE_CHANGED events
 *  - setGameLoadingProgress during load, game_ready when the first playable frame renders
 */

export type BridgePauseReason = 'platform' | 'audio' | 'visibility' | 'ad';

export interface BridgeEvents {
  onPauseChanged(reason: BridgePauseReason, paused: boolean): void;
}

interface MinimalBridge {
  initialize(): Promise<void>;
  setGameLoadingProgress(percent: number): void;
  isInitialized: boolean;
  platform: {
    id: string;
    language: string;
    isAudioEnabled: boolean;
    isPaused: boolean;
    sendMessage(msg: string, options?: unknown): Promise<unknown>;
    sendCustomMessage?(id: string): Promise<unknown>;
    on(name: string, cb: (payload: unknown) => void): void;
  };
  device: { type: string; os: string };
  storage: {
    get(key: string | string[], tryParseJson?: boolean): Promise<unknown>;
    set(key: string | string[], value: unknown): Promise<void>;
    delete(key: string | string[]): Promise<void>;
  };
  advertisement: {
    isInterstitialSupported: boolean;
    isRewardedSupported: boolean;
    isBannerSupported: boolean;
    interstitialState: string;
    rewardedState: string;
    rewardedPlacement: string | null;
    showInterstitial(placement?: string): void;
    showRewarded(placement?: string): void;
    on(name: string, cb: (payload: unknown) => void): void;
  };
  on?(name: string, cb: (payload: unknown) => void): void;
  EVENT_NAME?: Record<string, string>;
}

/** In-memory fallback so development without the SDK file still runs (never persists). */
function createDevShim(): MinimalBridge {
  const mem = new Map<string, string>();
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const emit = (n: string, p: unknown) => listeners.get(n)?.forEach((f) => f(p));
  const shim = {
    isInitialized: false,
    platform: {
      id: 'mock',
      language: 'en',
      isAudioEnabled: true,
      isPaused: false,
      sendMessage: async (msg: string) => {
        console.info('[bridge-shim] sendMessage', msg);
      },
      sendCustomMessage: async (id: string) => {
        console.info('[bridge-shim] sendCustomMessage', id);
      },
      on(n: string, cb: (p: unknown) => void) {
        if (!listeners.has(n)) listeners.set(n, new Set());
        listeners.get(n)!.add(cb);
      },
    },
    device: { type: 'desktop', os: 'windows' },
    storage: {
      get: async (key: string | string[]) =>
        Array.isArray(key) ? key.map((k) => mem.get(k) ?? null) : (mem.get(key) ?? null),
      set: async (key: string | string[], value: unknown) => {
        if (Array.isArray(key) && Array.isArray(value)) key.forEach((k, i) => mem.set(k, String(value[i])));
        else mem.set(String(key), String(value));
      },
      delete: async (key: string | string[]) => {
        for (const k of Array.isArray(key) ? key : [key]) mem.delete(k);
      },
    },
    advertisement: {
      isInterstitialSupported: false,
      isRewardedSupported: false,
      isBannerSupported: false,
      interstitialState: 'closed',
      rewardedState: 'closed',
      rewardedPlacement: null,
      showInterstitial: () => {},
      showRewarded: () => {},
      on(n: string, cb: (p: unknown) => void) {
        if (!listeners.has(n)) listeners.set(n, new Set());
        listeners.get(n)!.add(cb);
      },
    },
    on(n: string, cb: (p: unknown) => void) {
      if (!listeners.has(n)) listeners.set(n, new Set());
      listeners.get(n)!.add(cb);
    },
    initialize: async () => {
      shim.isInitialized = true;
      emit('initialized', true);
    },
    EVENT_NAME: {
      AUDIO_STATE_CHANGED: 'audio_state_changed',
      PAUSE_STATE_CHANGED: 'pause_state_changed',
      VISIBILITY_STATE_CHANGED: 'visibility_state_changed',
      INTERSTITIAL_STATE_CHANGED: 'interstitial_state_changed',
      REWARDED_STATE_CHANGED: 'rewarded_state_changed',
    },
  };
  return shim as unknown as MinimalBridge;
}

export class Bridge {
  private raw: MinimalBridge;
  private ready = false;

  language = 'en';
  deviceType = 'desktop';
  platformId = 'mock';
  /** Snapshot of ad-support flags, refreshed after init; drives UI feature hiding. */
  ads = { interstitial: false, rewarded: false, banner: false };

  onPauseChanged: BridgeEvents['onPauseChanged'] = () => {};

  constructor() {
    this.raw = (globalThis as { bridge?: MinimalBridge }).bridge ?? createDevShim();
  }

  /** Resolve the global bridge even if our module ran before the SDK script. */
  private static async waitForGlobal(timeoutMs = 8000): Promise<MinimalBridge | null> {
    const g = globalThis as { bridge?: MinimalBridge };
    if (g.bridge) return g.bridge;
    const t0 = performance.now();
    while (performance.now() - t0 < timeoutMs) {
      await new Promise((r) => setTimeout(r, 50));
      if (g.bridge) return g.bridge;
    }
    return null;
  }

  /** Required step: initialize the Bridge before the game loads anything. */
  async init(): Promise<void> {
    const found = await Bridge.waitForGlobal();
    if (found) this.raw = found;
    try {
      await this.raw.initialize();
    } catch (err) {
      // SDK docs: initialization failure must not block the game; keep going with defaults.
      console.error('[bridge] initialize failed, continuing with defaults', err);
    }
    this.ready = true;

    // Required: language from the platform only.
    try {
      const lang = this.raw.platform?.language;
      if (typeof lang === 'string' && lang.length >= 2) this.language = lang.slice(0, 2).toLowerCase();
    } catch { /* default stays 'en' */ }
    try {
      this.deviceType = String(this.raw.device?.type ?? 'desktop');
    } catch { /* default stays 'desktop' */ }
    try {
      this.platformId = String(this.raw.platform?.id ?? 'mock');
    } catch { /* default */ }
    try {
      this.ads.interstitial = !!this.raw.advertisement?.isInterstitialSupported;
      this.ads.rewarded = !!this.raw.advertisement?.isRewardedSupported;
      this.ads.banner = !!this.raw.advertisement?.isBannerSupported;
    } catch { /* defaults false */ }

    // Required: audio + pause state wiring. One universal handler covers ads too.
    const audioEnabled = (() => {
      try { return !!this.raw.platform.isAudioEnabled; } catch { return true; }
    })();
    if (!audioEnabled) this.onPauseChanged('audio', true);

    const ev = (name: string) => this.raw.EVENT_NAME?.[name] ?? name;
    try {
      this.raw.platform.on(ev('AUDIO_STATE_CHANGED'), (enabled) => {
        this.onPauseChanged('audio', !enabled);
      });
      this.raw.platform.on(ev('PAUSE_STATE_CHANGED'), (paused) => {
        this.onPauseChanged('platform', !!paused);
      });
    } catch { /* dev shim may lack events */ }

    // Hidden tab = pause + silence (Playgama 3.3.5, guides "one volume controller").
    document.addEventListener('visibilitychange', () => {
      this.onPauseChanged('visibility', document.visibilityState === 'hidden');
    });
  }

  get isReady(): boolean { return this.ready; }

  setLoadProgress(percent: number): void {
    try { this.raw.setGameLoadingProgress(Math.max(0, Math.min(100, Math.round(percent)))); } catch { /* noop */ }
  }

  gameReady(): void {
    try { void this.raw.platform.sendMessage('game_ready'); } catch { /* noop */ }
  }

  levelStarted(level: string, world?: string): void {
    try { void this.raw.platform.sendMessage('level_started', { level, ...(world ? { world } : {}) }); } catch { /* noop */ }
  }
  levelCompleted(level: string, world?: string): void {
    try { void this.raw.platform.sendMessage('level_completed', { level, ...(world ? { world } : {}) }); } catch { /* noop */ }
  }
  levelFailed(level: string, world?: string): void {
    try { void this.raw.platform.sendMessage('level_failed', { level, ...(world ? { world } : {}) }); } catch { /* noop */ }
  }
  /** Custom message: hook for config-driven interstitial auto-shows, e.g. "return_to_menu". */
  customMessage(id: string): void {
    try { void this.raw.platform.sendCustomMessage?.(id); } catch { /* noop */ }
  }

  // ---- Storage (the ONLY persistence path in the game) ----

  async loadRaw(keys: string[]): Promise<(string | null)[]> {
    try {
      const out = await this.raw.storage.get(keys, true);
      if (Array.isArray(out)) return out.map((v) => (v == null ? null : String(v)));
      // Some platforms return a record instead of an array.
      const rec = out as Record<string, unknown> | null;
      return keys.map((k) => (rec && rec[k] != null ? String(rec[k]) : null));
    } catch (err) {
      console.error('[bridge] storage.get failed', err);
      return keys.map(() => null);
    }
  }

  async saveRaw(pairs: [string, string][]): Promise<void> {
    try {
      await this.raw.storage.set(pairs.map(([k]) => k), pairs.map(([, v]) => v));
    } catch (err) {
      console.error('[bridge] storage.set failed', err);
    }
  }

  async deleteRaw(keys: string[]): Promise<void> {
    try { await this.raw.storage.delete(keys); } catch (err) { console.error('[bridge] storage.delete failed', err); }
  }

  // ---- Ads (shown only at natural breaks; the Bridge owns pacing) ----

  showInterstitial(placement: string): void {
    try { this.raw.advertisement.showInterstitial(placement); } catch { /* noop */ }
  }
  showRewarded(placement: string): void {
    try { this.raw.advertisement.showRewarded(placement); } catch { /* noop */ }
  }
  onAdState(name: 'interstitial_state_changed' | 'rewarded_state_changed', cb: (state: string) => void): void {
    try { this.raw.advertisement.on(name, (payload) => cb(String(payload))); } catch { /* noop */ }
  }
}
