import { dataFetch, initDataCache } from './cache';

/**
 * Turns the baked images into plain bytes, off the main thread.
 *
 * The globe is on screen and turning while most of its data is still arriving, and reading twelve
 * 2160 × 1080 images back out of a canvas is 10 to 20 ms of blocking work apiece: exactly one
 * dropped frame each, all through the opening move.
 */

export interface DecodeJob {
  id: number;
  version: string;
  width: number;
  height: number;
  /** Images of the same size, and which of their channels to keep. Interleaved in this order. */
  files: { url: string; channels: number[] }[];
}

export type DecodeResult = { id: number; pixels: Uint8Array<ArrayBuffer> } | { id: number; error: string };

/** Rows read back at a time. The whole relief at once would be 58 MB of RGBA for 15 MB of data. */
const STRIP = 256;

const decode = async ({ version, width, height, files }: DecodeJob): Promise<Uint8Array<ArrayBuffer>> => {
  await initDataCache(version);
  const bitmaps = await Promise.all(
    files.map(async ({ url }) => {
      const res = await dataFetch(url);
      if (!res.ok) throw new Error(`${res.status} loading ${url}`);
      return createImageBitmap(await res.blob());
    }),
  );

  const stride = files.reduce((n, f) => n + f.channels.length, 0);
  const out = new Uint8Array(width * height * stride);
  const canvas = new OffscreenCanvas(width, STRIP);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable');

  let first = 0;
  for (const [i, bitmap] of bitmaps.entries()) {
    const { url, channels } = files[i]!;
    if (bitmap.width !== width || bitmap.height !== height) {
      throw new Error(`${url}: ${bitmap.width}×${bitmap.height}, expected ${width}×${height}`);
    }
    for (let y = 0; y < height; y += STRIP) {
      const rows = Math.min(STRIP, height - y);
      ctx.clearRect(0, 0, width, STRIP);
      ctx.drawImage(bitmap, 0, -y);
      const rgba = ctx.getImageData(0, 0, width, rows).data;
      for (const [c, channel] of channels.entries()) {
        let to = y * width * stride + first + c;
        for (let from = channel; from < rgba.length; from += 4, to += stride) out[to] = rgba[from]!;
      }
    }
    first += channels.length;
    bitmap.close();
  }
  return out;
};

const post = (result: DecodeResult, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: DecodeResult, t: Transferable[]): void }).postMessage(result, transfer);

self.addEventListener('message', ({ data }: MessageEvent<DecodeJob>) => {
  decode(data).then(
    (pixels) => post({ id: data.id, pixels }, [pixels.buffer]),
    (error) => post({ id: data.id, error: String(error?.message ?? error) }),
  );
});
