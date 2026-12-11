/**
 * Chunk builder worker.
 *
 * Chunk geometry used to be generated on the main thread — one 200 m tile costs
 * 10–40 ms of pure CPU, and crossing a tile boundary needs five of them, so the
 * frame stalled for a fifth of a second every time you drove onto a new tile
 * (the p99 hitch in the perf traces). Here the same deterministic build runs off
 * the main thread; only typed arrays come back, transferred, not copied.
 *
 * Protocol:
 *   main -> worker  { type: 'init',  layout, meta }          once
 *   main -> worker  { type: 'build', key, chunk }            per tile
 *   main -> worker  { type: 'cancel', keys }                 no longer wanted
 *   worker -> main  { type: 'built', key, buffers, buildMs } per tile
 */
import { buildChunkBuffers, type ChunkBuffers, type LayoutLite } from '../world/chunkCore.ts';
import type { ChunkTexMeta } from '../render/textures.ts';
import type { ChunkData } from '../world/layout.ts';

type InMsg =
  | { type: 'init'; layout: LayoutLite; meta: ChunkTexMeta }
  | { type: 'build'; key: string; chunk: ChunkData }
  | { type: 'cancel'; keys: string[] };

export interface BuiltMsg {
  type: 'built';
  key: string;
  buffers: ChunkBuffers;
  buildMs: number;
}

interface Scope {
  onmessage: ((e: MessageEvent<InMsg>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const ctx = self as unknown as Scope;

let layout: LayoutLite | null = null;
let meta: ChunkTexMeta | null = null;
const cancelled = new Set<string>();

ctx.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    layout = msg.layout;
    meta = msg.meta;
    return;
  }
  if (msg.type === 'cancel') {
    for (const k of msg.keys) cancelled.add(k);
    return;
  }
  if (msg.type !== 'build' || !layout || !meta) return;
  if (cancelled.has(msg.key)) { cancelled.delete(msg.key); return; }

  const t0 = performance.now();
  const buffers = buildChunkBuffers(layout, msg.chunk, meta);
  const transfer: ArrayBuffer[] = [];
  for (const s of Object.values(buffers.slots)) {
    if (!s) continue;
    transfer.push(
      s.pos.buffer as ArrayBuffer, s.nrm.buffer as ArrayBuffer,
      s.uv.buffer as ArrayBuffer, s.col.buffer as ArrayBuffer,
      s.reg.buffer as ArrayBuffer, s.idx.buffer as ArrayBuffer,
    );
  }
  ctx.postMessage(
    { type: 'built', key: msg.key, buffers, buildMs: performance.now() - t0 } satisfies BuiltMsg,
    transfer,
  );
};
