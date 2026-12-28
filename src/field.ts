import * as THREE from 'three';
import type { Decode } from './decode';

/**
 * The baked monthly temperature field, arriving one month at a time.
 *
 * Any one date needs only the two months either side of it, so those two are all the first picture
 * waits for and the other ten follow behind it. Until a month is in, nothing here will answer for
 * it: `ready` says so, and the globe draws bare ground rather than a neighbour's numbers.
 *
 * The bytes are decoded exactly once and serve two consumers: a `DataArrayTexture` for the shader,
 * and a CPU-side copy for the readouts. Sharing one decode is not just a saving — it means the
 * number reported under the cursor is read from the same bytes the GPU is drawing, so the readout
 * cannot drift from the picture.
 */

export interface Meta {
  width: number;
  height: number;
  months: number;
  tMin: number;
  tMax: number;
  /** Digest of every raster this build wrote — the key the client-side cache is named after. */
  version: string;
  quantisationC: number;
  observed: { min: number; max: number };
  /**
   * The terrain raster's grid, the hillshade byte that means "no slope", and how far the shade
   * swings either side of it — measured at build time, because the two sides are far from equal.
   */
  terrain: { width: number; height: number; flat: number; scale: number };
  /** The elevation grid, and the metres its byte range spans. */
  elevation: { width: number; height: number; maxMetres: number; peakMetres: number };
  monthLabels: string[];
  sources: { layer: string; name: string; period: string; quantity: string }[];
}

export interface Reading {
  celsius: number;
  isLand: boolean;
}

export interface Field {
  meta: Meta;
  texture: THREE.DataArrayTexture;
  /** Bilinear sample at a geographic point, blended across the continuous month. */
  sampleAt(lon: number, lat: number, month: number): Reading;
  /**
   * The raw encoded temperature byte (0–255), nearest-neighbour, blended across the month.
   *
   * Feeds the auto-exposure histogram. Nearest rather than bilinear because it is both cheaper and
   * the more honest input to a histogram — interpolation would invent values that aren't in the
   * data and smear the extremes the window is trying to find.
   */
  sampleByte(lon: number, lat: number, month: number): number;
  /**
   * Is this point land? Nearest-neighbour, without paying for a full reading.
   *
   * The auto-exposure histogram needs to know *whether* a sample is land far more often than it
   * needs the temperature there, and a bilinear mask would be meaningless anyway — a texel is land
   * or it is not, and 0.5 is not "half a coast".
   */
  isLand(lon: number, lat: number, month: number): boolean;
  /** Whether both months either side of this position have arrived. */
  ready(month: number): boolean;
  /** Moves a date to the front of the queue: somebody is looking at it. */
  want(month: number): void;
  /** The twelve monthly means at a point; null for the months still on their way. */
  yearAt(lon: number, lat: number): (number | null)[];
  /** How much of the land, or of the sea, is within `tolerance` degrees of a temperature, 0–1. */
  shareNear(celsius: number, tolerance: number, land: boolean, month: number): number;
  /** Called with each month as it arrives, and at once for every month already in. */
  onMonth(fn: (month: number) => void): void;
}

/** Downloads in flight at once. Few enough that a date somebody asks for is never far behind. */
const IN_FLIGHT = 3;

/** Every nth cell each way is enough to say "2 % of the land", at a ninth of the work. */
const SHARE_STEP = 3;

/**
 * The manifest, fetched on its own and never cached.
 *
 * It carries the `version` the raster cache is keyed by, so caching it would be circular: a stale
 * manifest would keep pointing at the generation it was stale for.
 */
export const loadMeta = async (base = import.meta.env.BASE_URL): Promise<Meta> => {
  const res = await fetch(`${base}data/meta.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${res.status} loading meta.json`);
  return (await res.json()) as Meta;
};

/** Resolves as soon as the date in `first` can be drawn; the rest of the year keeps coming. */
export const loadField = async (
  meta: Meta,
  decode: Decode,
  first: number,
  base = import.meta.env.BASE_URL,
): Promise<Field> => {
  const { width: W, height: H, months: M } = meta;
  const wrap = (month: number) => ((month % M) + M) % M;
  const bracket = (month: number): [number, number] => {
    const m0 = Math.floor(wrap(month));
    return [m0, (m0 + 1) % M];
  };

  // Two channels per texel: R = temperature, G = land mask. Dropping B and A in the decoder is what
  // keeps this at ~56 MB of VRAM instead of ~112 MB.
  const packed = new Uint8Array(W * H * M * 2);
  const have: boolean[] = Array(M).fill(false);

  const texture = new THREE.DataArrayTexture(packed, W, H, M);
  texture.format = THREE.RGFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  // Longitude is cyclic: repeat wrapping lets the shader interpolate across the ±180° seam instead
  // of clamping into a visible stripe down the Pacific.
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace; // this is data, not colour

  const ready = (month: number) => bracket(month).every((m) => have[m]);

  // -----------------------------------------------------------------------------------------------
  // arrival
  // -----------------------------------------------------------------------------------------------
  const listeners: ((month: number) => void)[] = [];
  /** Months not asked for yet, the next one first. */
  let queue = Array.from({ length: M }, (_, i) => i);
  /** Months that failed twice. They wait for somebody to want a date before they are tried again. */
  const stalled: number[] = [];
  let flying = 0;

  /** Outward from a date: its own two months, then the ones a scrub or playback reaches first. */
  const order = (month: number) => {
    const [m0] = bracket(month);
    const steps = (m: number) => {
      const ahead = (m - m0 + M) % M;
      return Math.min(ahead, M - ahead + 1);
    };
    queue.sort((a, b) => steps(a) - steps(b));
  };

  const load = async (m: number): Promise<void> => {
    const url = `${base}data/tavg_${String(m + 1).padStart(2, '0')}.webp`;
    const layer = await decode(W, H, [{ url, channels: [0, 1] }]);
    packed.set(layer, m * W * H * 2);
    have[m] = true;
    // Only this layer goes to the GPU. Before the first draw there is no texture to add it to yet,
    // and the pending layers are then exactly the ones worth uploading.
    texture.addLayerUpdate(m);
    texture.needsUpdate = true;
    for (const fn of listeners) fn(m);
  };

  const pump = () => {
    while (flying < IN_FLIGHT && queue.length > 0) {
      flying++;
      const m = queue.shift()!;
      load(m)
        // One retry after a pause, for a phone that lost its signal for a moment.
        .catch(() => new Promise((ok) => setTimeout(ok, 1500)).then(() => load(m)))
        .catch((err) => {
          console.error(`${meta.monthLabels[m]} did not load`, err);
          stalled.push(m);
        })
        .finally(() => {
          flying--;
          pump();
        });
    }
  };

  const want = (month: number) => {
    if (ready(month)) return;
    queue.push(...stalled.splice(0));
    order(month);
    pump();
  };

  const span = meta.tMax - meta.tMin;
  const toCelsius = (byte: number) => meta.tMin + (byte / 255) * span;

  /** Bilinear read of one month layer, matching what the GPU's own filtering produces. */
  const readMonth = (m: number, fx: number, fy: number): { t: number; land: number } => {
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const wx = fx - x0;
    const wy = fy - y0;
    const xa = ((x0 % W) + W) % W;
    const xb = (xa + 1) % W;
    const ya = Math.min(Math.max(y0, 0), H - 1);
    const yb = Math.min(Math.max(y0 + 1, 0), H - 1);
    const base = m * W * H * 2;
    const at = (y: number, x: number) => base + (y * W + x) * 2;

    const ia = at(ya, xa);
    const ib = at(ya, xb);
    const ic = at(yb, xa);
    const id = at(yb, xb);
    const wa = (1 - wx) * (1 - wy);
    const wb = wx * (1 - wy);
    const wc = (1 - wx) * wy;
    const wd = wx * wy;

    return {
      t: packed[ia]! * wa + packed[ib]! * wb + packed[ic]! * wc + packed[id]! * wd,
      // nearest for the mask: a blended land/sea flag would be meaningless
      land: packed[at(wy < 0.5 ? ya : yb, wx < 0.5 ? xa : xb) + 1]!,
    };
  };

  const sampleAt = (lon: number, lat: number, month: number): Reading => {
    const fx = ((lon + 180) / 360) * W - 0.5;
    const fy = ((90 - lat) / 180) * H - 0.5;
    const [m0, m1] = bracket(month);
    const f = wrap(month) - m0;
    const a = readMonth(m0, fx, fy);
    const b = readMonth(m1, fx, fy);
    const q = a.t + (b.t - a.t) * f;
    return {
      celsius: toCelsius(q),
      isLand: (f < 0.5 ? a.land : b.land) > 127,
    };
  };

  /** Nearest-neighbour byte read from one month layer. */
  const byteAt = (m: number, fx: number, fy: number): number => {
    const x = ((Math.round(fx) % W) + W) % W;
    const y = Math.min(Math.max(Math.round(fy), 0), H - 1);
    return packed[(m * W * H + y * W + x) * 2]!;
  };

  const sampleByte = (lon: number, lat: number, month: number): number => {
    const fx = ((lon + 180) / 360) * W - 0.5;
    const fy = ((90 - lat) / 180) * H - 0.5;
    const [m0, m1] = bracket(month);
    const f = wrap(month) - m0;
    const a = byteAt(m0, fx, fy);
    return a + (byteAt(m1, fx, fy) - a) * f;
  };

  const isLand = (lon: number, lat: number, month: number): boolean => {
    const fx = ((lon + 180) / 360) * W - 0.5;
    const fy = ((90 - lat) / 180) * H - 0.5;
    const [m] = bracket(month);
    const x = ((Math.round(fx) % W) + W) % W;
    const y = Math.min(Math.max(Math.round(fy), 0), H - 1);
    return packed[(m * W * H + y * W + x) * 2 + 1]! > 127;
  };

  const yearAt = (lon: number, lat: number) => {
    const fx = ((lon + 180) / 360) * W - 0.5;
    const fy = ((90 - lat) / 180) * H - 0.5;
    return have.map((is, m) => (is ? toCelsius(readMonth(m, fx, fy).t) : null));
  };

  const shareNear = (celsius: number, tolerance: number, land: boolean, month: number): number => {
    const [m0, m1] = bracket(month);
    const f = wrap(month) - m0;
    const [a, b] = [m0 * W * H * 2, m1 * W * H * 2];
    const at = ((celsius - meta.tMin) / span) * 255;
    const within = (tolerance / span) * 255;
    let near = 0;
    let all = 0;
    for (let y = SHARE_STEP >> 1; y < H; y += SHARE_STEP) {
      // A cell's share of the Earth shrinks toward the poles with the cosine of its latitude.
      const area = Math.cos(((90 - ((y + 0.5) / H) * 180) * Math.PI) / 180);
      let rowNear = 0;
      let rowAll = 0;
      for (let x = SHARE_STEP >> 1; x < W; x += SHARE_STEP) {
        const i = (y * W + x) * 2;
        if (packed[a + i + 1]! > 127 !== land) continue;
        rowAll++;
        const t = packed[a + i]!;
        if (Math.abs(t + (packed[b + i]! - t) * f - at) <= within) rowNear++;
      }
      near += rowNear * area;
      all += rowAll * area;
    }
    return all > 0 ? near / all : 0;
  };

  order(first);
  const needed = bracket(first);
  queue = queue.filter((m) => !needed.includes(m));
  await Promise.all(needed.map(load));
  pump();

  return {
    meta,
    texture,
    sampleAt,
    sampleByte,
    isLand,
    ready,
    want,
    yearAt,
    shareNear,
    onMonth: (fn) => {
      listeners.push(fn);
      have.forEach((is, m) => is && fn(m));
    },
  };
};
