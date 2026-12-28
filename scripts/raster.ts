import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';

/**
 * How the rasters are stored: lossless WebP. Every byte comes back as it went in, from files a
 * third smaller than the same PNGs, and all browsers that have WebGL 2 read it.
 */

/** Writes one byte per texel (a gray image) or three (RGB), and gives back the file's own bytes. */
export const writeRaster = async (file: string, data: Uint8Array, width: number, height: number): Promise<Buffer> => {
  const channels = data.length / (width * height);
  if (channels !== 1 && channels !== 3) throw new Error(`${file}: ${channels} channels, expected 1 or 3`);
  const buf = await sharp(data, { raw: { width, height, channels } }).webp({ lossless: true, quality: 100, effort: 6 }).toBuffer();
  await writeFile(file, buf);
  return buf;
};

/** The RGBA bytes of a raster, the way a canvas hands them to the page. */
export const readRaster = async (file: string): Promise<{ data: Buffer; width: number; height: number }> => {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
