/**
 * Mulberry32 — fast, deterministic PRNG.
 * Seedable, good statistical quality, 32-bit output.
 */
export class Mulberry32 {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Returns uint32 in [0, 2^32-1]. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0);
  }

  /** Returns float in [0, 1). */
  nextFloat(): number {
    return this.next() / 0x100000000;
  }

  /** Returns float in [min, max). */
  nextRange(min: number, max: number): number {
    return min + this.nextFloat() * (max - min);
  }

  /** Returns int in [min, max] inclusive. */
  nextInt(min: number, max: number): number {
    return Math.floor(this.nextRange(min, max + 1));
  }

  /** Returns boolean with given probability. */
  nextBool(prob = 0.5): boolean {
    return this.nextFloat() < prob;
  }

  /** Reset to seed. */
  reset(seed: number): void {
    this.state = seed >>> 0;
  }

  /** Clone with same state. */
  clone(): Mulberry32 {
    const c = new Mulberry32(0);
    c.state = this.state;
    return c;
  }
}

/** SplitMix64 for generating 64-bit seeds from a string. */
export function hashSeed(str: string): number {
  let h = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 0xbf58476d);
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 0x94d049bb);
    h = (h ^ (h >>> 16)) >>> 0;
  }
  return h >>> 0;
}
