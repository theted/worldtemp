import * as THREE from 'three';
import type { Decode } from './decode';

/**
 * The terrain raster: a hillshade and a coastline, at five times the temperature field's detail.
 *
 * Kept apart from `field.ts` because it answers a different question. The temperature layers are
 * *data* — twelve of them, sampled on the CPU as well as the GPU, and their bytes are quoted back
 * to the reader. This is one layer of scenery: it is never sampled on the CPU, never reported, and
 * only ever modulates how the surface already looks. Loading it separately is also what lets it be
 * a different size, which is the entire point — coastline detail has nothing to do with how finely
 * temperature is known, so it should not be paid for twelve times over.
 */

export interface Terrain {
  texture: THREE.DataTexture;
  width: number;
  height: number;
}

export const loadTerrain = async (
  width: number,
  height: number,
  decode: Decode,
  base = import.meta.env.BASE_URL,
): Promise<Terrain> => {
  // Two single-channel files rather than one interleaved image. PNG predicts each byte from its
  // neighbour along the row, and a hillshade's fine texture is the hardest thing here to predict;
  // interleaving it with a mask and two constant channels put three unrelated bytes between every
  // pair the filter could have used and cost six times the size.
  const packed = await decode(width, height, [
    { url: `${base}data/relief.png`, channels: [0] },
    { url: `${base}data/landmask.png`, channels: [0] },
  ]);

  const texture = new THREE.DataTexture(packed, width, height, THREE.RGFormat);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  // Mipmaps matter more here than for the temperature field: this raster carries detail far finer
  // than a pixel when the globe is small on screen, and without them it would crawl with aliasing
  // as the camera moves. The temperature field is smooth enough not to need them.
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.wrapS = THREE.RepeatWrapping; // longitude is cyclic, as in field.ts
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;

  return { texture, width, height };
};
