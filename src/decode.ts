import type { DecodeJob, DecodeResult } from './decode.worker';

/** Asks the worker for the bytes of one or more same-sized images; see `decode.worker.ts`. */
export type Decode = (
  width: number,
  height: number,
  files: DecodeJob['files'],
) => Promise<Uint8Array<ArrayBuffer>>;

export const createDecoder = (version: string): Decode => {
  const worker = new Worker(new URL('./decode.worker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<number, { ok(p: Uint8Array<ArrayBuffer>): void; no(e: Error): void }>();
  let next = 0;

  worker.addEventListener('message', ({ data }: MessageEvent<DecodeResult>) => {
    const job = waiting.get(data.id);
    waiting.delete(data.id);
    if ('pixels' in data) job?.ok(data.pixels);
    else job?.no(new Error(data.error));
  });
  // The worker's own script failing to load never answers a message, so it has to fail them all.
  worker.addEventListener('error', (e) => {
    for (const job of waiting.values()) job.no(new Error(e.message || 'the image decoder did not start'));
    waiting.clear();
  });

  return (width, height, files) =>
    new Promise((ok, no) => {
      const id = next++;
      waiting.set(id, { ok, no });
      worker.postMessage({ id, version, width, height, files } satisfies DecodeJob);
    });
};
