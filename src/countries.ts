import * as THREE from 'three';
import { UNLISTED } from './unlisted';
import { dataFetch } from './cache';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { FeatureCollection, Polygon, MultiPolygon, Position } from 'geojson';
import { lonLatToVec3 } from './geo';

/**
 * The country vector layer: outlines to draw, and anchors to hang names off.
 *
 * Both come out of a single fetch and a single parse of Natural Earth's 110 m countries file
 * (105 KB, public domain), which already carries `properties.name` for all 177 features — so
 * labelling costs no extra data and no extra request.
 *
 * A pure heat map is beautiful and completely disorienting: without outlines it is genuinely hard
 * to tell the Sahara from central Australia. The outlines also double as a test — because they are
 * built from the projection convention in `geo.ts` while the field is sampled by the shader's own
 * UVs, any error in that convention shows up instantly as borders floating off the coast.
 */

/** Lines sit fractionally proud of the surface so they aren't swallowed by depth precision. */
const RADIUS = 1.0015;

/**
 * Maximum angular gap, in degrees, between successive vertices.
 *
 * Natural Earth stores long straight runs — some political borders are a single segment spanning
 * tens of degrees. On a plane that's fine; on a sphere the straight chord between two such vertices
 * cuts *through* the globe and vanishes behind it. Subdividing keeps every segment hugging the
 * surface.
 */
const MAX_STEP_DEG = 1.5;

/** Natural Earth already abbreviates ("Dem. Rep. Congo", "Bosnia and Herz."); this one it doesn't. */
const SHORT_NAMES: Record<string, string> = {
  'United States of America': 'United States',
};

/** The same names written out, for the one place that has room for them and is read aloud. */
const FULL_NAMES: Record<string, string> = {
  'United States of America': 'United States',
  'Bosnia and Herz.': 'Bosnia and Herzegovina',
  'Central African Rep.': 'Central African Republic',
  'Dem. Rep. Congo': 'DR Congo',
  'Dominican Rep.': 'Dominican Republic',
  'Eq. Guinea': 'Equatorial Guinea',
  'Falkland Is.': 'Falkland Islands',
  'Fr. S. Antarctic Lands': 'French Southern Lands',
  Macedonia: 'North Macedonia',
  'N. Cyprus': 'Northern Cyprus',
  'S. Sudan': 'South Sudan',
  'Solomon Is.': 'Solomon Islands',
  'W. Sahara': 'Western Sahara',
  eSwatini: 'Eswatini',
};

export interface CountryAnchor {
  name: string;
  /** Unit vector at the country's area-weighted centre. */
  position: THREE.Vector3;
  /** Angular radius in radians: how much of the sphere the country spans, for label priority. */
  radius: number;
}

/** Normalised height at a geographic point — `Elevation.sampleAt`, without the import cycle. */
export type Sampler = (lon: number, lat: number) => number;

export interface Countries {
  /** Dark backing pass and the bright line itself, both sharing one geometry. */
  lines: THREE.Group;
  /** Must be told the drawing-buffer size; screen-space line width depends on it. */
  setResolution(width: number, height: number): void;
  /** Lifts the outlines onto displaced terrain; `0` puts them back on the sphere. */
  setExaggeration(k: number): void;
  anchors: CountryAnchor[];
  nameAt: NameAt;
  /** Fades both passes together; 1 is as drawn. */
  setOpacity(k: number): void;
  dispose(): void;
}

/**
 * Border widths in CSS pixels.
 *
 * `THREE.LineBasicMaterial` cannot do this: WebGL's `lineWidth` is capped at 1 by every desktop
 * driver, which is why the outlines were previously a hairline that disappeared against a bright
 * surface. `LineSegments2` builds each segment as an instanced quad instead, so width is real and
 * resolution-independent.
 *
 * Two passes: a dark one slightly wider than the bright one, giving every border a halo. That is
 * what lets a single line colour stay legible over a ramp that runs from near-black violet to pale
 * gold — the same trick the country labels use.
 */
const LINE_WIDTH = 0.85;
const HALO_WIDTH = 1.9;

// -----------------------------------------------------------------------------------------------
// outlines
// -----------------------------------------------------------------------------------------------

function addRing(ring: Position[], target: number[], heights: number[], elev: Sampler | null) {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();

  for (let i = 0; i < ring.length - 1; i++) {
    const [lon0, lat0] = ring[i] as [number, number];
    const [lon1, lat1] = ring[i + 1] as [number, number];

    // Longitude difference taken the short way round, so a segment crossing the antimeridian is
    // subdivided across the seam instead of being dragged the long way around the planet.
    let dLon = lon1 - lon0;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    const dLat = lat1 - lat0;

    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dLon), Math.abs(dLat)) / MAX_STEP_DEG));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps;
      const t1 = (s + 1) / steps;
      const lonA = lon0 + dLon * t0;
      const latA = lat0 + dLat * t0;
      const lonB = lon0 + dLon * t1;
      const latB = lat0 + dLat * t1;
      lonLatToVec3(lonA, latA, RADIUS, a);
      lonLatToVec3(lonB, latB, RADIUS, b);
      target.push(a.x, a.y, a.z, b.x, b.y, b.z);
      // Recorded per vertex so the outlines can be lifted onto displaced terrain later. Without it
      // a raised Himalaya simply swallows the borders drawn across it, which is worse than no
      // displacement at all: the map loses the very thing that makes it readable.
      heights.push(elev ? elev(lonA, latA) : 0, elev ? elev(lonB, latB) : 0);
    }
  }
}

// -----------------------------------------------------------------------------------------------
// label anchors
// -----------------------------------------------------------------------------------------------

/**
 * Area-weighted centre of one ring, computed on the sphere rather than in lon/lat.
 *
 * Working in 3-D matters for two reasons. It makes the antimeridian a non-event — Russia and Fiji
 * would otherwise average their eastern and western halves into the middle of the wrong ocean — and
 * weighting each triangle of the fan by its area stops the result being dragged toward whichever
 * part of the outline happens to be most densely sampled, which for most countries is the coast.
 */
function ringCentre(
  ring: Position[],
): { centre: THREE.Vector3; area: number; radius: number } | null {
  if (ring.length < 4) return null;

  const v = ring.map(([lon, lat]) => lonLatToVec3(lon as number, lat as number, 1));
  const v0 = v[0]!;
  const centre = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();
  let area = 0;

  for (let i = 1; i < v.length - 1; i++) {
    const a = v[i]!;
    const b = v[i + 1]!;
    const tri = cross.crossVectors(e1.subVectors(a, v0), e2.subVectors(b, v0)).length() * 0.5;
    if (tri <= 0) continue;
    area += tri;
    centre.x += ((v0.x + a.x + b.x) / 3) * tri;
    centre.y += ((v0.y + a.y + b.y) / 3) * tri;
    centre.z += ((v0.z + a.z + b.z) / 3) * tri;
  }
  if (area <= 0) return null;
  centre.divideScalar(area).normalize();

  let radius = 0;
  for (const p of v) {
    const ang = Math.acos(Math.min(Math.max(centre.dot(p), -1), 1));
    if (ang > radius) radius = ang;
  }
  return { centre, area, radius };
}

/**
 * One anchor per country, placed on its largest landmass.
 *
 * Largest-only rather than area-weighted across every polygon: averaging France with French Guiana,
 * or Norway with Svalbard, puts the label in the sea.
 */
function anchorFor(name: string, geometry: Polygon | MultiPolygon): CountryAnchor | null {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let best: { centre: THREE.Vector3; area: number; radius: number } | null = null;

  for (const poly of polys) {
    const outer = poly[0];
    if (!outer) continue;
    const c = ringCentre(outer);
    if (c && (!best || c.area > best.area)) best = c;
  }
  if (!best) return null;

  return { name: SHORT_NAMES[name] ?? name, position: best.centre, radius: best.radius };
}

// -----------------------------------------------------------------------------------------------
// names of places
// -----------------------------------------------------------------------------------------------

/** What to call a point: its country, or what it is near, or null when nothing is. */
export type NameAt = (lon: number, lat: number, landAt: LandAt) => string | null;
export type LandAt = (lon: number, lat: number) => boolean;

/** How far from a border a point may be and still be called near it, in degrees of arc. */
const NEAR = 3;

/** How far to walk over land looking for the outline a point belongs to, in steps of a land cell. */
const STEP = 1 / 6;
const WALK = 9;

type Countrylike = { type: string; properties: unknown; geometry: Polygon | MultiPolygon };

/** Russia and Fiji cross the date line. Carry on past 180° there instead of jumping to −180°. */
const unwrap = (ring: Position[]) => {
  let turn = 0;
  return ring.map(([lon, lat], i): [number, number] => {
    const step = i > 0 ? lon! - ring[i - 1]![0]! : 0;
    if (Math.abs(step) > 180) turn -= Math.sign(step) * 360;
    return [lon! + turn, lat!];
  });
};

export const createNameAt = (features: readonly Countrylike[]): NameAt => {
  const countries = features.flatMap(({ properties, geometry }) => {
    const name = (properties as { name?: string } | null)?.name;
    if (!name) return [];
    const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return [{ name: FULL_NAMES[name] ?? name, rings: polys.flat().map(unwrap) }];
  });

  /**
   * Even-odd over every ring at once, so a hole (Lesotho in South Africa) is outside.
   */
  const contains = (rings: [number, number][][], lon: number, lat: number) => {
    let inside = false;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!;
        const [xj, yj] = ring[j]!;
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  };

  /** Degrees of arc to the nearest border, on a plane squeezed to fit this latitude. */
  const distance = (rings: [number, number][][], lon: number, lat: number) => {
    const k = Math.max(Math.cos((lat * Math.PI) / 180), 0.05);
    const dx = (x: number) => ((((x - lon) % 360) + 540) % 360 - 180) * k;
    let best = Infinity;
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = [dx(ring[i - 1]![0]), ring[i - 1]![1] - lat];
        const [bx, by] = [dx(ring[i]![0]), ring[i]![1] - lat];
        if (Math.abs(ax - bx) > 90 * k) continue; // the two ends sit on either side of the far seam
        const len = (bx - ax) ** 2 + (by - ay) ** 2;
        const t = len > 0 ? Math.min(Math.max(-(ax * (bx - ax) + ay * (by - ay)) / len, 0), 1) : 0;
        best = Math.min(best, Math.hypot(ax + (bx - ax) * t, ay + (by - ay) * t));
      }
    }
    return best;
  };

  const holds = ({ rings }: { rings: [number, number][][] }, lon: number, lat: number) =>
    [lon, lon + 360, lon - 360].some((x) => contains(rings, x, lat));
  const inside = (lon: number, lat: number) => countries.find((c) => holds(c, lon, lat))?.name;

  /**
   * The outlines are 1:110m and the land mask is thirty times finer, so a harbour city is often
   * outside every polygon while being plainly on land. Walk from it over land to the first outline
   * it reaches. An island never gets there, which is right: the nearest border is not its owner.
   */
  const reach = (lon: number, lat: number, landAt: LandAt) => {
    const seen = new Set(['0,0']);
    let edge = [[0, 0]];
    for (let step = 0; step < WALK && edge.length > 0; step++) {
      const next: number[][] = [];
      for (const [i, j] of edge) {
        for (const [x, y] of [[i! + 1, j!], [i! - 1, j!], [i!, j! + 1], [i!, j! - 1]]) {
          const key = `${x},${y}`;
          const [atLon, atLat] = [((lon + x! * STEP + 540) % 360) - 180, lat + y! * STEP];
          if (seen.has(key) || !landAt(atLon, atLat)) continue;
          seen.add(key);
          const name = inside(atLon, atLat);
          if (name) return name;
          next.push([x!, y!]);
        }
      }
      edge = next;
    }
    return undefined;
  };

  /** Land to the climate data, which has air temperatures over lakes, and to nobody else. */
  const caspian = (lon: number, lat: number) =>
    lat > 36.5 && lat < 47 && lon > 46.7 && lon < 54.2 ? 'Caspian Sea' : undefined;

  return (lon, lat, landAt) => {
    const isLand = landAt(lon, lat);
    if (isLand) {
      // Its outline goes round the pole instead of enclosing it, so on a flat map it has no inside.
      if (lat < -60) return 'Antarctica';
      const k = Math.cos((lat * Math.PI) / 180);
      const unlisted = UNLISTED.find(([, y, x, r]) => Math.hypot(lat - y, (lon - x) * k) <= r);
      const name = unlisted?.[0] ?? inside(lon, lat) ?? caspian(lon, lat) ?? reach(lon, lat, landAt);
      if (name) return name;
    }
    let near: { name: string; d: number } | null = null;
    for (const country of countries) {
      const d = holds(country, lon, lat) ? 0 : distance(country.rings, lon, lat);
      if (d < (near?.d ?? NEAR)) near = { name: country.name, d };
    }
    return near && `${isLand ? 'Island near' : 'Sea off'} ${near.name}`;
  };
};

// -----------------------------------------------------------------------------------------------

export const loadCountries = async (
  elev: Sampler | null = null,
  base = import.meta.env.BASE_URL,
): Promise<Countries> => {
  const res = await dataFetch(`${base}geo/countries-110m.json`);
  if (!res.ok) throw new Error(`${res.status} loading country borders`);
  const topo = (await res.json()) as Topology<{ countries: GeometryCollection }>;
  const fc = feature(topo, topo.objects.countries) as FeatureCollection<Polygon | MultiPolygon>;

  const positions: number[] = [];
  const heights: number[] = [];
  const anchors: CountryAnchor[] = [];

  for (const f of fc.features) {
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const poly of polys) for (const ring of poly) addRing(ring, positions, heights, elev);

    const name = (f.properties as { name?: string } | null)?.name;
    if (name) {
      const anchor = anchorFor(name, f.geometry);
      if (anchor) anchors.push(anchor);
    }
  }

  const geometry = new LineSegmentsGeometry();
  const displaced = positions.slice();
  geometry.setPositions(displaced);

  /**
   * Re-lifts every vertex to the terrain's height for the current exaggeration.
   *
   * Rebuilding the whole buffer looks wasteful, and would be if it ran every frame — but it runs
   * only while the displacement is easing in or out, which is under a second, and the alternative
   * is patching `LineMaterial`'s instanced vertex shader to sample the elevation itself. Forty
   * thousand floats is not worth that.
   */
  let lastK = -1;
  const setExaggeration = (k: number) => {
    if (Math.abs(k - lastK) < 1e-6) return;
    lastK = k;
    for (let v = 0; v < heights.length; v++) {
      const scale = (RADIUS + heights[v]! * k) / RADIUS;
      displaced[v * 3] = positions[v * 3]! * scale;
      displaced[v * 3 + 1] = positions[v * 3 + 1]! * scale;
      displaced[v * 3 + 2] = positions[v * 3 + 2]! * scale;
    }
    geometry.setPositions(displaced);
  };

  const HALO_OPACITY = 0.24;
  const LINE_OPACITY = 0.44;
  const make = (color: number, linewidth: number, opacity: number, order: number) => {
    const material = new LineMaterial({
      color,
      linewidth,
      opacity,
      transparent: true,
      // depth *test* stays on, so the far hemisphere's borders stay hidden behind the globe
      depthWrite: false,
    });
    const mesh = new LineSegments2(geometry, material);
    mesh.renderOrder = order;
    // The geometry is a full sphere shell; three's computed bounds would cull it at high zoom.
    mesh.frustumCulled = false;
    return mesh;
  };

  const halo = make(0x100822, HALO_WIDTH, HALO_OPACITY, 1);
  const line = make(0xffffff, LINE_WIDTH, LINE_OPACITY, 2);

  const lines = new THREE.Group();
  lines.add(halo, line);

  return {
    lines,
    anchors,
    nameAt: createNameAt(fc.features),
    setOpacity: (k) => {
      halo.material.opacity = HALO_OPACITY * k;
      line.material.opacity = LINE_OPACITY * k;
    },
    setExaggeration,
    setResolution: (width, height) => {
      (halo.material as LineMaterial).resolution.set(width, height);
      (line.material as LineMaterial).resolution.set(width, height);
    },
    dispose: () => {
      geometry.dispose();
      (halo.material as LineMaterial).dispose();
      (line.material as LineMaterial).dispose();
    },
  };
};
