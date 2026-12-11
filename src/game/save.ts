/**
 * Persistence. Bridge storage is the only real path; localStorage is the
 * development / offline fallback required by the platform guidelines.
 */
import type { Bridge } from '../platform/bridge.ts';
import type { Lang } from '../i18n/i18n.ts';

const KEY = 'nm_save_v2';

export interface SaveData {
  currency: number;
  owned: string[];
  selected: string;
  paint: number;
  shards: number[];
  bestTime: number | null;
  bestDrift: number;
  quality: 'auto' | 'low' | 'medium' | 'high' | 'ultra';
  assists: boolean;
  language: Lang;
  muted: boolean;
  weather: 'clear' | 'rain' | 'fog';
}

export const DEFAULT_SAVE: SaveData = {
  currency: 12000,
  owned: ['kestrel_gt'],
  selected: 'kestrel_gt',
  // -1 means "use the car's own factory paint". A literal colour here silently
  // overrode every car's paint with the same navy, so changing a def's colour had
  // no visible effect at all.
  paint: -1,
  shards: [],
  bestTime: null,
  bestDrift: 0,
  quality: 'high',
  assists: true,
  language: 'en',
  muted: false,
  weather: 'clear',
};

export class SaveManager {
  private data: SaveData = { ...DEFAULT_SAVE };
  private saveTimer: number | null = null;

  constructor(private bridge: Bridge) {}

  get current(): SaveData { return this.data; }

  async load(): Promise<SaveData> {
    let raw: string | null = null;
    try {
      const [v] = await this.bridge.loadRaw([KEY]);
      raw = v;
    } catch { /* fall through */ }

    if (!raw) {
      try { raw = localStorage.getItem(KEY); } catch { /* storage blocked */ }
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<SaveData>;
        this.data = { ...DEFAULT_SAVE, ...parsed };
      } catch {
        this.data = { ...DEFAULT_SAVE };
      }
    }
    return this.data;
  }

  /** Debounced write: never more than one storage call per second. */
  save(patch: Partial<SaveData>): void {
    this.data = { ...this.data, ...patch };
    if (this.saveTimer != null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.flush(), 900);
  }

  async flush(): Promise<void> {
    const json = JSON.stringify(this.data);
    try { localStorage.setItem(KEY, json); } catch { /* blocked */ }
    try { await this.bridge.saveRaw([[KEY, json]]); } catch { /* offline */ }
  }

  reset(): void {
    this.data = { ...DEFAULT_SAVE };
    void this.flush();
  }
}
