import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Field } from './field';
import {
  makeRampTexture,
  paletteById,
  zeroPosition,
  DEFAULT_PALETTE_ID,
  type Palette,
} from './ramp';
import type { Countries } from './countries';
import { createLabels, type Labels } from './labels';
import { createStars, STARS_DEFAULT_AMOUNT } from './stars';
import type { Terrain } from './terrain';
import type { Elevation } from './elevation';
import { createExposure, type TempWindow } from './exposure';
import { fieldSpecs, type FieldId, type FieldSpec } from './fields';
import { monthToDayOfYear } from './calendar';
import { dayLength, solarDeclination, SUNRISE_ZENITH_DEG } from './sun';
import { lonLatToVec3, vec3ToLonLat } from './geo';
import { ALIKE_CELSIUS, ALIKE_HOURS, type Place, type View } from './place';

/**
 * The globe itself: an unlit, colour-mapped sphere, country outlines, names, and a starfield.
 *
 * Three things here are continuous rather than discrete, and all three matter to how it feels: the
 * month, the colour window, and the palette. Each is an eased parameter rather than a switch, so
 * scrubbing, zooming and changing palette all read as movement rather than as jump cuts.
 *
 * It draws only when something changed. Whatever can change the picture calls `wake`, frames then
 * run until one comes out identical to the last, and the loop stops there: a globe nobody is
 * touching costs nothing.
 */

/**
 * The flat grounds the ocean can fall back to when its colouring is switched off.
 *
 * Declared here in 0–1 so the shader and the hover swatch cannot drift: the `uSea` uniform eases
 * toward one of these arrays, and `seaToneCss` is the same numbers for the DOM.
 *
 * Both sit well clear of the page background. The first mute was a near-black a hair above
 * `--color-ink`, and the whole sea read as a hole cut through the planet rather than as a surface.
 * They stay dark and desaturated enough to sit behind the colour-mapped land instead of competing
 * with it — the blue for a globe that still looks like one, the grey for a land field with no hue
 * anywhere else to argue with.
 *
 * Glass is the exception, on purpose: that first near-black mute was fun to look at, so it is kept
 * as a choice and taken the rest of the way. Its tint is blended over the far hemisphere, so the
 * continents on the back of the planet show through, mirrored, as they would through a real one.
 */
export type SeaTone = 'blue' | 'grey' | 'glass';
export const SEA_TONES: Record<SeaTone, [number, number, number]> = {
  blue: [0.157, 0.282, 0.408],
  grey: [0.384, 0.396, 0.408],
  glass: [0.09, 0.15, 0.23],
};

/**
 * How opaque the glass sea is where it faces you. It climbs to fully opaque at the limb, which is
 * Fresnel reflection, and the cue that makes the sphere read as glass rather than as a hole.
 */
const GLASS_ALPHA = 0.3;
/** The far hemisphere through the glass, dimmed so it reads as behind the near surface. */
const GLASS_FAR = 0.42;

export const isSeaTone = (t: unknown): t is SeaTone =>
  typeof t === 'string' && Object.keys(SEA_TONES).includes(t);

/**
 * How far the tallest ground rises above the sphere, as a fraction of its radius.
 *
 * Real relief is invisible at this scale and always has been on every globe ever made: Everest is
 * 8.8 km against a 6371 km radius, 0.14% — thinner than the varnish on a schoolroom globe. So the
 * question is not whether to exaggerate but by how much, and the honest answer is "until ranges
 * read and nothing else does".
 *
 * 0.035 is about 25x. At that gain the Himalaya, Andes, Rockies, Alps and the Antarctic dome stand
 * clear at the limb, while a 500 m plateau moves by a fifth of a percent of the radius and stays
 * the flat thing it is. Push it much past this and continents start to look like crumpled foil.
 */
const MAX_EXAGGERATION = 0.035;

/**
 * Whether the 3-D relief layer exists at all.
 *
 * Displacement needs vertices to displace, and a sphere carrying enough of them is a cost paid on
 * every frame whether or not the layer is switched on. Behind the flag the globe goes back to the
 * tessellation it had before, and the layer's control is not offered; in front of it the sphere is
 * 28x heavier. Kept as a flag rather than deleted because the feature works -- it is the standing
 * cost of being *able* to use it that wants more thought.
 */
export const RELIEF_3D_ENABLED = false;

/** Segments around and over the sphere. Displacement is the only thing that needs the fine grid. */
const SPHERE_SEGMENTS = RELIEF_3D_ENABLED ? [1024, 512] : [192, 96];

export const seaToneCss = (tone: SeaTone) =>
  `rgb(${SEA_TONES[tone].map((c) => Math.round(c * 255)).join(' ')})`;

const VERTEX = /* glsl */ `
  uniform sampler2D uElev;
  uniform float uExag;

  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    // The sphere has unit radius, so each vertex position *is* its own outward normal and
    // displacement is a scalar on the vector itself. The v flip matches the fragment shader's:
    // the raster's first row is 90 N while the sphere's v = 0 is the south pole.
    //
    // Note the surface normal is deliberately left alone. Nothing here is lit, so a normal that
    // still points straight out costs nothing visually -- only the rim term reads it, and the rim
    // lives at the silhouette where the displacement is a fraction of a degree of arc. Deriving
    // true normals would mean three texture fetches per vertex to light a surface that has no
    // diffuse term to light.
    float h = texture(uElev, vec2(uv.x, 1.0 - uv.y)).r;
    vec4 worldPos = modelMatrix * vec4(position * (1.0 + h * uExag), 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2DArray;

  uniform sampler2DArray uField;
  uniform sampler2D uTerrain;
  uniform float uReliefFlat;
  uniform float uReliefScale;
  uniform sampler2D uRampA;
  uniform sampler2D uRampB;
  uniform float uRampBlend;
  uniform float uDivergingA;
  uniform float uDivergingB;
  uniform float uZero;
  uniform float uMonth;
  uniform float uMonths;
  uniform float uLo;
  uniform float uHi;
  uniform float uDither;
  uniform float uRelief;
  uniform float uOcean;
  uniform vec3 uSea;
  uniform float uGlass;
  uniform float uDaylight;
  uniform float uDecl;
  uniform float uRim;
  uniform float uReady;
  uniform float uTerrainOn;
  uniform float uAlike;
  uniform float uAlikeAt;
  uniform float uAlikeTol;
  uniform float uAlikeLand;

  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vViewDir;

  // Under GLSL3 three keeps its varying defines but deliberately skips the usual
  // "#define gl_FragColor pc_fragColor" (WebGLProgram.js), so the output is declared here.
  layout(location = 0) out vec4 fragColor;

  // Interleaved gradient noise (Jimenez). Cheaper than a hash and, more to the point, far better
  // distributed over neighbouring pixels than white noise, so the same dither amplitude reads as
  // fine grain rather than as speckle.
  float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  const float PI = 3.141592653589793;

  // Hours between sunrise and sunset at a latitude, given the sun's declination.
  //
  // The branchless twin of dayLength() in sun.ts, sharing its zenith constant by interpolation so
  // the two cannot drift. The clamp is what removes the polar branches: where the sun's daily
  // circle never meets the horizon there is no hour angle, and 0 and 24 hours are exactly the right
  // answers at the two ends. The denominator is floored so the poles, where cos(phi) vanishes,
  // divide to a large signed number rather than to NaN.
  float dayLength(float lat) {
    float phi = radians(lat);
    float c = (cos(radians(${SUNRISE_ZENITH_DEG})) - sin(phi) * sin(uDecl))
            / max(cos(phi) * cos(uDecl), 1e-6);
    return (24.0 / PI) * acos(clamp(c, -1.0, 1.0));
  }

  // Stretches each side of a diverging ramp independently so its midpoint lands on the field's
  // reference value -- 0 C, or 12 hours -- wherever that falls in the current window. Without this,
  // "white means freezing" would only be true when the window happened to be symmetric about it.
  float zeroSplit(float w) {
    return w < uZero
      ? (w / max(uZero, 1e-4)) * 0.5
      : 0.5 + ((w - uZero) / max(1.0 - uZero, 1e-4)) * 0.5;
  }

  void main() {
    // The data's first row is 90 N, while the sphere's v = 0 is the south pole, so v is flipped
    // here rather than by reordering the array - the CPU sampler in field.ts stays north-first.
    vec2 uvT = vec2(vUv.x, 1.0 - vUv.y);

    // Continuous month: mix the two bracketing layers, wrapping December into January.
    float m = mod(uMonth, uMonths);
    float i0 = floor(m);
    float i1 = mod(i0 + 1.0, uMonths);
    float f = fract(m);

    vec2 sa = texture(uField, vec3(uvT, i0)).rg;
    vec2 sb = texture(uField, vec3(uvT, i1)).rg;
    float t = mix(sa.r, sb.r, f);
    float land = mix(sa.g, sb.g, f);

    // The value before the dither, for deciding what is alike: noise must not decide that.
    float value = uDaylight > 0.5 ? dayLength(vUv.y * 180.0 - 90.0) / 24.0 : t;

    // Dither. Temperature is stored as one 8-bit channel, which is invisible across the full range
    // but becomes visible terracing once a narrow window is stretched over the whole ramp: the
    // field is smooth and slowly varying, so wide runs of neighbouring texels share a byte and
    // bilinear filtering has nothing to interpolate between.
    //
    // The amplitude is a full quantisation step, not half of one. Half a step only roughens the
    // boundary between two plateaus; a full step makes adjacent plateaus' noise overlap, which is
    // what actually lets the eye integrate them back into a continuous gradient.
    t += (ign(gl_FragCoord.xy) - 0.5) * uDither;

    // The second field. It is computed, not sampled: day length falls out of the fragment's own
    // latitude and one uniform, so it needs no texture, no download and none of the dither above --
    // there is nothing quantised about it to hide. vUv.y runs south to north, matching uvToLonLat.
    //
    // Switched rather than cross-faded. Every other parameter here eases because it is genuinely
    // continuous, but a temperature morphing into a duration would pass through values that are
    // neither, under a legend labelling them in one unit or the other.
    if (uDaylight > 0.5) t = value;

    // Window the value. Absolute mode is simply uLo = 0, uHi = 1, so there is no branch and no
    // second code path to keep in sync.
    float w = clamp((t - uLo) / max(uHi - uLo, 1e-4), 0.0, 1.0);
    float wSplit = zeroSplit(w);

    vec3 col = mix(
      texture(uRampA, vec2(mix(w, wSplit, uDivergingA), 0.5)).rgb,
      texture(uRampB, vec2(mix(w, wSplit, uDivergingB), 0.5)).rgb,
      uRampBlend
    );

    // A month still on its way is bare ground, not a colour: any colour would be a reading.
    col = mix(vec3(0.085, 0.095, 0.165), col, uReady);

    // --- terrain ---------------------------------------------------------------------------
    // Coastline and hillshade both come from the terrain raster rather than from the temperature
    // field's own mask, which is five times coarser. What looked wrong at full zoom was never the
    // line's width -- fwidth keeps that constant -- but the contour it traced: the half-way
    // crossing of a 10-arcmin mask is a rounded lobe, not a fjord.
    //
    // The temperature field's own mask above still decides which *measurement* is reported, since
    // that genuinely is a 10-arcmin fact. This decides only what is drawn.
    //
    // Until that raster is in, the coarse mask stands in for it, so the first picture has coasts.
    vec2 terr = texture(uTerrain, uvT).rg;
    float coastMask = mix(land, terr.g, uTerrainOn);

    // Signed about the hillshade's flat value, which Natural Earth also uses for the ocean it clips
    // away -- so this is zero over water and zero over level ground, and non-zero only where there
    // is relief to show. No mask is needed to keep it off the sea.
    //
    // Normalised by the measured swing rather than by the headroom above flat. Level ground sits at
    // 206 of 255, so the lit side has a sixth of the room the shaded side has; dividing by the lit
    // side would send deep shadow past -2 and clip the surface under it to black.
    float shade = clamp((terr.r - uReliefFlat) / uReliefScale, -1.0, 1.0) * uTerrainOn;

    // Muting the sea to a flat ground is not merely cosmetic: with the ocean hidden the auto-
    // exposure histogram drops ocean samples too, so the ramp is spent entirely on the land field.
    // Applied before the shading below, so the coastline still draws over the flat water.
    col = mix(mix(uSea, col, coastMask), col, uOcean);

    // The shading modulates brightness over a colour-mapped field, which the unlit rule otherwise
    // forbids, and here it is a real cost: a slope makes one temperature read as two shades. It
    // earns the exception by being tied to the ground rather than to any value, and by living
    // behind a toggle -- turn relief off and the surface is a pure function of what is measured.
    float coastWidth = fwidth(coastMask) * 1.6 + 1e-5;
    float coast = 1.0 - smoothstep(0.0, coastWidth, abs(coastMask - 0.5));

    // Ocean sits very slightly recessed, so the eye reads land as the raised surface.
    col *= mix(1.0 - 0.06 * uRelief, 1.0, coastMask);

    // The hillshade itself. Kept well under the coastline's contrast: it is there to give the eye
    // a sense of ground, not to compete with the quantity the globe exists to show.
    col *= 1.0 + shade * 0.50 * uRelief;

    // A contrast-inverting shoreline: darkens where the ground is bright, lightens where it is
    // dark. A single fixed colour would disappear at one end of every ramp.
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 edge = mix(col + vec3(0.20), col * 0.62, step(0.5, luma));
    col = mix(col, edge, coast * 0.85 * uRelief);

    // Everywhere like the pinned place, lit; everywhere else, night. Alike places share one value and
    // so, by construction, one ramp colour, which is why they can afford to give it up for a light:
    // on the dark end of a ramp their own colour would vanish. The rest keeps its hue at a fraction
    // of its brightness, so the map underneath stays readable.
    //
    // Like is compared with like: air over land with air over land, water with water. It is the
    // field's own mask that decides, the one the readout goes by.
    if (uAlike > 0.0) {
      float soft = clamp(fwidth(value), 1e-4, uAlikeTol);
      float near = 1.0 - smoothstep(uAlikeTol - soft * 0.5, uAlikeTol + soft * 0.5, abs(value - uAlikeAt));
      float kind = uAlikeLand < 0.0 ? 1.0 : 1.0 - abs(step(0.5, land) - uAlikeLand);
      float lit = near * kind;
      vec3 night = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, 0.55) * vec3(0.24, 0.25, 0.32);
      vec3 light = mix(col, vec3(1.0, 0.91, 0.80), 0.82) * (1.0 + shade * 0.35 * uRelief);
      col = mix(col, mix(night, light, lit), uAlike);
    }

    // Only a muted sea can be glass, and land never is.
    float glass = uGlass * (1.0 - uOcean);

    // The far hemisphere, seen from inside through the glass: its land, dimmed, and none of its
    // sea. three draws a blended double-sided material back faces first, so the near surface is
    // composited over this.
    //
    // Told apart by FLIP_SIDED, not gl_FrontFacing. three draws that back pass by flipping the
    // winding (gl.frontFace(CW)) rather than the culled face, so to the GPU the far hemisphere's
    // triangles *are* front-facing, and a gl_FrontFacing test never sees a back face at all.
  #ifdef FLIP_SIDED
    float farAlpha = coastMask * glass;
    if (farAlpha < 0.004) discard;
    fragColor = vec4(col * ${GLASS_FAR}, farAlpha);
    return;
  #endif

    // Deliberately no diffuse term. Shading a colour-mapped surface would make one temperature
    // read as two different colours depending on which way it faces, quietly breaking the promise
    // the legend makes. Form comes from the silhouette, the borders, and this rim alone - and the
    // rim is confined to the very edge, where the surface is too foreshortened to read a value off.
    float facing = max(dot(normalize(vNormalW), normalize(vViewDir)), 0.0);

    // The muted sea is the one surface allowed a shading term, because it is the one surface that
    // no longer carries a value. Without it, a flat fill under a rim that brightens the edge is
    // exactly how glass is drawn, and the sea reads as translucent however opaque its colour is. A
    // solid body darkens toward its limb, so this does, and holds the rim back over the muted sea.
    // Glass wants precisely the cue this removes, so glass is spared it.
    float muted = (1.0 - coastMask) * (1.0 - uOcean) * (1.0 - uGlass);
    col *= mix(1.0, 0.45 + 0.55 * sqrt(facing), muted);

    float rim = 1.0 - facing;
    col += vec3(0.20, 0.40, 0.72) * pow(rim, 3.5) * uRim * (1.0 - 0.75 * muted);

    float seaAlpha = mix(${GLASS_ALPHA}, 1.0, pow(rim, 3.0));
    fragColor = vec4(col, mix(1.0, mix(seaAlpha, 1.0, coastMask), glass));
  }
`;

/** Seconds for a mode or palette change to cross-fade. */
const MODE_TAU = 0.3;

/** Where the globe is facing on a first visit: central Europe, tilted to keep the Med in frame. */
const OPENING_LON = 15;
const OPENING_LAT = 45;
const OPENING_FILL = 0.92;
const ZOOM_TAU = 0.15;
const LIFT_TAU = 0.14;

/**
 * The opening move: the globe eases in from further out, so the page arrives at Europe rather
 * than cutting to it.
 *
 * The distance is interpolated in *log* space — `settled · FROM^(1-k)` — because equal steps in
 * distance are not equal steps in apparent zoom. Interpolating the raw number makes the approach
 * look like it slams on the brakes at the end however gentle the easing curve is; interpolating
 * the ratio gives a constant perceived rate, so the curve you pick is the curve you see.
 */
const INTRO_SECONDS = 3.2;
const INTRO_FROM = 3.6;

/**
 * Quintic ease-out: two thirds of the approach is covered in the first fifth of the time, and the
 * rest is spent settling. The globe rushes in and then glides the last stretch, rather than the
 * approach moving at one speed and stopping.
 */
const easeOutQuint = (t: number) => 1 - (1 - t) ** 5;

/**
 * Soft zoom stops, and the spring that enforces them.
 *
 * OrbitControls' own damping is an exponential decay toward a target, which cannot overshoot —
 * so it can glide, but it can never bounce. The stops it is given below are deliberately wider
 * than these, leaving a band the camera may be pulled into; this spring then pulls it back.
 * `SPRING_D` sits below critical damping (2·√SPRING_K ≈ 27.6), and that gap is the bounce.
 */
const DIST_MIN = 1.25;
const DIST_MAX = 6;
const SPRING_K = 190;
const SPRING_D = 12;
/** Past critical, for somebody who asked for less motion: it comes back, and does not bounce. */
const SPRING_D_CALM = 30;

/**
 * The same band at the poles. OrbitControls stops dead a hair short of each pole, which made it the
 * one place a drag hit a wall; now the camera may run into the last few degrees and is sprung back.
 */
const POLAR_SOFT = 0.12;
const POLAR_HARD = 0.01;

/** Seconds to turn to a place, and to make a step with the arrow keys. */
const FLIGHT_SECONDS = 0.9;
const STEP_SECONDS = 0.22;

/** A press that moves less than this, for less than this, is a click on the globe and not a drag. */
const TAP_SLOP_PX = 8;
const TAP_MAX_MS = 500;

export interface Globe {
  /** Continuous position in the year, 0 = mid-January, wrapping at 12. */
  month: number;
  /** Which quantity the surface draws. */
  field: FieldId;
  /** The active field's descriptor — what the legend and the readout must label. */
  readonly spec: FieldSpec;
  /** Whether the colour scale follows what is on screen, or stays pinned to the full range. */
  relative: boolean;
  /** Active palette id; changes cross-fade. */
  palette: string;
  labels: boolean;
  borders: boolean;
  /** Land/sea relief and the derived coastline. */
  relief: boolean;
  /** Whether the ocean is colour-mapped at all, or muted to a flat ground. */
  ocean: boolean;
  /** The flat ground the sea shows while `ocean` is off. */
  seaTone: SeaTone;
  /** Whether the surface is displaced by real elevation. */
  height: boolean;
  /** How many stars, 0 (none) to 1 (the densest field); see `starCount`. */
  starAmount: number;
  /** The colour window currently in force, in °C — what the legend must label. */
  readonly window: TempWindow;
  /** Eased 0→1 across a palette change, so the legend can cross-fade in step. */
  readonly rampBlend: number;
  /** The two palettes currently being cross-faded between. */
  readonly palettePair: { from: Palette; to: Palette };
  /** Latest cursor position on the globe, or null when the pointer is off it. */
  readonly hover: { lon: number; lat: number } | null;
  /** Page position of that reading: the cursor, or the middle of the globe for the keyboard. */
  readonly hoverClient: { readonly x: number; readonly y: number };
  /** The pinned place, marked on the surface wherever it turns. */
  place: Place | null;
  /** Light up everywhere like the pinned place, on the date and in the field being shown. */
  alike: boolean;
  /** How far up the globe sits from the middle, in pixels, to clear what is at the bottom. */
  lift: number;
  /** Read the pinned place out beside its pin, for when the timeline is not there to do it. */
  readPin: boolean;
  /** Camera position, for persistence. */
  readonly cameraPosition: THREE.Vector3;
  /** The same as a place and a zoom, which mean the same thing on another screen. */
  readonly view: View;
  zoom(direction: 'in' | 'out'): void;
  resetView(): void;
  /** Turns the globe to a view; the zoom stays as it is when none is given. */
  goTo(view: Place & { zoom?: number }): void;
  /** Turns the globe a step, in degrees. */
  turn(lon: number, lat: number): void;
  /** Where a point of the surface is on the page, or null while it is round the back. */
  locate(place: Place): { x: number; y: number } | null;
  /** Called when a point of the surface is clicked, tapped, or picked with Enter. */
  onPick(fn: (place: Place) => void): void;
  /** Called after every frame with the seconds since the last one. */
  onFrame(fn: (dt: number) => void): void;
  /** Asks for a frame. Setting any of the properties above already does. */
  wake(): void;
  setTerrain(terrain: Terrain): void;
  setCountries(countries: Countries): void;
  dispose(): void;
}

export interface GlobeOptions {
  /** Restored camera position; when given, the opening framing is skipped. */
  camera?: [number, number, number] | undefined;
  relative?: boolean | undefined;
  palette?: string | undefined;
  labels?: boolean | undefined;
  borders?: boolean | undefined;
  relief?: boolean | undefined;
  ocean?: boolean | undefined;
  seaTone?: SeaTone | undefined;
  starAmount?: number | undefined;
  height?: boolean | undefined;
  field?: FieldId | undefined;
  month?: number | undefined;
  place?: Place | null | undefined;
  alike?: boolean | undefined;
  /** Open on this view instead of `camera`; what a shared link asks for. */
  view?: (Place & { zoom?: number }) | undefined;
  /** Real heights, only when the sphere was built to be bent by them. */
  elevation?: Elevation | undefined;
}

/** One texel, for a raster that has not arrived or is never going to. */
const blankTexture = (format: THREE.PixelFormat, bytes: number[]) => {
  const tex = new THREE.DataTexture(new Uint8Array(bytes), 1, 1, format);
  tex.needsUpdate = true;
  return tex;
};

export const createGlobe = (
  container: HTMLElement,
  field: Field,
  options: GlobeOptions = {},
): Globe => {
  const { tMin, tMax } = field.meta;
  const scene = new THREE.Scene();

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const pixelRatio = Math.min(devicePixelRatio, 2);
  renderer.setPixelRatio(pixelRatio);
  // Output conversion off: the ramps hold authored sRGB bytes and reach the framebuffer untouched,
  // so the globe and the CSS legend are the same colours rather than merely similar ones. Nothing
  // is lost by skipping linear-space maths here, because nothing is lit.
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.className = 'sky block h-full w-full touch-none';
  // A globe that can only be turned by dragging cannot be used without a mouse, so it takes the
  // keyboard focus and says what the keys do.
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', 'Globe. Arrow keys turn it, plus and minus zoom, Enter picks the place in the middle.');
  container.appendChild(canvas);

  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 200);
  if (options.camera) {
    camera.position.fromArray(options.camera);
  } else {
    // Only the direction matters until the viewport is measured.
    lonLatToVec3(OPENING_LON, OPENING_LAT, 1, camera.position);
  }

  // OrbitControls damps rotation but applies each dolly immediately. Keep its target intact so
  // successive wheel, pinch and button inputs accumulate while the rendered view catches up.
  const view = camera.clone();
  const controls = new OrbitControls(camera, canvas);
  controls.rotateSpeed = 0.46;
  controls.minPolarAngle = POLAR_HARD;
  controls.maxPolarAngle = Math.PI - POLAR_HARD;
  controls.enablePan = false;
  // Wider than the soft stops on purpose — this is the slack the rubber band is allowed to use.
  // OrbitControls clamps the radius inside its own update(), so anything tighter here would flatten
  // the overshoot before the spring ever saw it.
  controls.minDistance = DIST_MIN - 0.12;
  controls.zoomSpeed = 0.7;

  /** Target of the opening move, set when the viewport is measured. */
  let settledDist = 0;
  /** 0→1 across the opening move. Reaching 1 hands the distance back to the controls. */
  let intro = calm.matches ? 1 : 0;
  /** Radial velocity carried by the rubber band, in world units per second. */
  let distVel = 0;
  /** The same, for the polar angle, in radians per second. */
  let polarVel = 0;
  const orbit = new THREE.Spherical();

  // Touching the globe mid-intro ends it. Nothing snaps: the intro only *writes* the distance
  // while it is running, so stopping it simply leaves the camera wherever it had reached.
  controls.addEventListener('start', () => {
    intro = 1;
    flight = null;
  });

  /** A turn under way, from one direction to another. */
  let flight: { from: THREE.Vector3; to: THREE.Vector3; t: number; seconds: number } | null = null;

  // Palette textures are built once and kept; switching is a cross-fade between two of them.
  const rampTextures = new Map<string, THREE.DataTexture>();
  const rampFor = (p: Palette) => {
    let tex = rampTextures.get(p.id);
    if (!tex) {
      tex = makeRampTexture(p.stops);
      rampTextures.set(p.id, tex);
    }
    return tex;
  };

  let paletteFrom = paletteById(options.palette ?? DEFAULT_PALETTE_ID);
  let paletteTo = paletteFrom;

  // Saved state is only as trustworthy as the build that wrote it.
  const initialSea: SeaTone = isSeaTone(options.seaTone) ? options.seaTone : 'blue';
  const seaTarget = new THREE.Vector3();

  const uniforms = {
    uField: { value: field.texture },
    uTerrain: { value: blankTexture(THREE.RGFormat, [field.meta.terrain.flat, 0]) },
    uTerrainOn: { value: 0 },
    uElev: { value: options.elevation?.texture ?? blankTexture(THREE.RedFormat, [0]) },
    uExag: { value: 0 },
    uReliefFlat: { value: field.meta.terrain.flat / 255 },
    uReliefScale: { value: field.meta.terrain.scale / 255 },
    uRampA: { value: rampFor(paletteFrom) },
    uRampB: { value: rampFor(paletteTo) },
    uRampBlend: { value: 1 },
    uDivergingA: { value: paletteFrom.kind === 'diverging' ? 1 : 0 },
    uDivergingB: { value: paletteTo.kind === 'diverging' ? 1 : 0 },
    uZero: { value: zeroPosition(tMin, tMax) },
    uMonth: { value: 0 },
    uMonths: { value: field.meta.months },
    uLo: { value: 0 },
    uHi: { value: 1 },
    uDither: { value: 2 / 255 }, // full quantisation step, peak-to-peak
    uRelief: { value: options.relief === false ? 0 : 1 },
    uOcean: { value: options.ocean === false ? 0 : 1 },
    uSea: { value: new THREE.Vector3(...SEA_TONES[initialSea]) },
    uGlass: { value: initialSea === 'glass' ? 1 : 0 },
    uDaylight: { value: options.field === 'daylight' ? 1 : 0 },
    uDecl: { value: 0 },
    uRim: { value: 1 },
    uReady: { value: 1 },
    uAlike: { value: options.alike && options.place ? 1 : 0 },
    uAlikeAt: { value: 0 },
    uAlikeTol: { value: 0.01 },
    uAlikeLand: { value: -1 },
  };

  const material = new THREE.ShaderMaterial({
    // sampler2DArray and texture() need GLSL ES 3.0, which also means declaring the fragment
    // output explicitly -- see the note in FRAGMENT above.
    glslVersion: THREE.GLSL3,
    uniforms,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    // ShaderMaterial alone defaults this to true, which silently skips three's back-faces-first
    // pass for blended two-sided drawing. Glass depends on that pass; opaque drawing ignores it.
    forceSinglePass: false,
  });

  // 192x96 is ample for a sphere that stays a sphere. Displacement needs vertices to displace, and
  // at 1024x512 a quad spans about 20 arcmin -- finer than the elevation grid it samples, and
  // enough to bend a mountain range. Faceting is not the constraint it would normally be: with no
  // diffuse term, flat-shaded quads are invisible everywhere except the silhouette.
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(1, SPHERE_SEGMENTS[0], SPHERE_SEGMENTS[1]),
    material,
  );
  scene.add(sphere);

  const stars = createStars();
  stars.setPixelRatio(pixelRatio);
  scene.add(stars.points);

  let countries: Countries | null = null;
  let labels: Labels | null = null;

  // The pin is DOM like the names are, and for the same reasons. The name and the numbers beside it
  // are the timeline's to say, so the mark itself is only decoration to a screen reader.
  const pin = document.createElement('div');
  pin.className = 'pin';
  pin.setAttribute('aria-hidden', 'true');
  /** What the arrow keys aim with. */
  const reticle = document.createElement('div');
  reticle.className = 'reticle';
  reticle.setAttribute('aria-hidden', 'true');
  container.append(pin, reticle);
  const pinPoint = new THREE.Vector3();

  const exposure = createExposure(field);

  // ---------------------------------------------------------------------------------------------
  // hover
  // ---------------------------------------------------------------------------------------------
  const raycaster = new THREE.Raycaster();
  const hitPoint = new THREE.Vector3();
  const pointer = new THREE.Vector2();
  let hover: Place | null = null;
  /** What the readout follows: nothing, the cursor, or the middle of the globe. */
  let aiming: 'none' | 'cursor' | 'centre' = 'none';
  const hoverClient = { x: 0, y: 0 };

  /**
   * The point of the globe under a ray.
   *
   * Intersected analytically rather than against the mesh. `intersectObject` tests every triangle --
   * there is no BVH on a plain Mesh -- so it cost a few thousand tests a frame at the old
   * tessellation and over a million at the new one, for a shape whose intersection is a quadratic.
   * Same maths as the auto-exposure sampler, and exact rather than tessellated.
   */
  const pointAt = (ndc: THREE.Vector2): Place | null => {
    raycaster.setFromCamera(ndc, view);
    const { origin: o, direction: d } = raycaster.ray;
    const b = o.dot(d);
    const disc = b * b - (o.dot(o) - 1);
    const t = disc > 0 ? -b - Math.sqrt(disc) : -1; // near root: the hemisphere facing us
    return t > 0 ? vec3ToLonLat(hitPoint.copy(d).multiplyScalar(t).add(o)) : null;
  };

  const aim = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    hoverClient.x = e.clientX;
    hoverClient.y = e.clientY;
  };

  // A finger is not a hovering cursor: its moves are drags (they rotate the globe) and it "leaves"
  // the moment it lifts. So only a mouse or a pen gets the floating readout, and a tap does what a
  // click does: it pins the place, and the timeline has room for everything the readout would say.
  const pickers: ((place: Place) => void)[] = [];
  const pick = (place: Place | null) => {
    if (place) for (const fn of pickers) fn({ lon: place.lon, lat: place.lat });
  };
  const presses = new Map<number, { x: number; y: number; t: number; multi: boolean }>();
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    // A second finger makes it a pinch, for every finger on the glass.
    const multi = presses.size > 0;
    if (multi) presses.forEach((p) => (p.multi = true));
    presses.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), multi });
  };
  const onPointerUp = (e: PointerEvent) => {
    const down = presses.get(e.pointerId);
    presses.delete(e.pointerId);
    if (!down || down.multi) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) >= TAP_SLOP_PX) return;
    if (performance.now() - down.t >= TAP_MAX_MS) return;
    aim(e);
    pick(pointAt(pointer));
    // The timeline has the reading now. The floating one would only cover the pin just placed, so
    // it waits for the mouse to go looking for another.
    aiming = 'none';
    wake();
  };
  const onPointerCancel = (e: PointerEvent) => {
    presses.delete(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    aim(e);
    aiming = 'cursor';
    wake();
  };
  const onPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || aiming !== 'cursor') return;
    aiming = 'none';
    wake();
  };
  // Clicking the globe must not take the keyboard focus: the arrow keys would stop moving through
  // the year and start turning the globe, for somebody who only meant to drag it. What had the
  // focus still loses it, as it would on any other click on the page.
  const onMouseDown = (e: MouseEvent) => {
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };
  const onFocus = () => {
    aiming = 'centre';
    wake();
  };
  const onBlur = () => {
    if (aiming === 'centre') aiming = 'none';
    wake();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Steps shrink as you get closer, so one press always moves the picture about as far.
    const step = (e.shiftKey ? 24 : 8) / Math.max(api.view.zoom, 1);
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const move = moves[e.key];
    if (move) api.turn(...move);
    else if (e.key === 'Enter') pick(centre());
    else return;
    aiming = move ? 'centre' : 'none';
    e.preventDefault();
    e.stopPropagation();
  };
  const onRestored = () => {
    revision++;
    wake();
  };
  const listeners = [
    ['pointermove', onPointerMove],
    ['pointerleave', onPointerLeave],
    ['pointerdown', onPointerDown],
    ['pointerup', onPointerUp],
    ['pointercancel', onPointerCancel],
    ['mousedown', onMouseDown],
    ['focus', onFocus],
    ['blur', onBlur],
    ['keydown', onKeyDown],
    ['webglcontextrestored', onRestored],
  ] as [string, EventListener][];
  for (const [type, fn] of listeners) canvas.addEventListener(type, fn);
  // OrbitControls answers a wheel or a drag by moving the camera; this is how the loop hears of it.
  const wakers = ['pointerdown', 'pointerup', 'wheel', 'touchmove'];
  const onInput = () => wake();
  for (const type of wakers) canvas.addEventListener(type, onInput, { passive: true });

  // ---------------------------------------------------------------------------------------------
  // resize + loop
  // ---------------------------------------------------------------------------------------------
  let viewW = 1;
  let viewH = 1;

  let focalLength = 0;
  let fitDistance = 0;
  let maxDistance = DIST_MAX;
  let skyRadius = 0;

  const resize = () => {
    const { clientWidth: w, clientHeight: h } = container;
    if (w === 0 || h === 0) return;
    // Cached so the label layer can project into screen space without reading layout each frame.
    viewW = w;
    viewH = h;
    renderer.setSize(w, h, false);
    view.aspect = w / h;
    view.updateProjectionMatrix();
    applyLift();
    focalLength = h / (2 * Math.tan(THREE.MathUtils.degToRad(view.fov / 2)));
    const radius = Math.min(w, h) * OPENING_FILL / 2;
    const distance = intro < 1 ? settledDist : camera.position.length();
    const wasFit = fitDistance === 0 ? !options.camera : Math.abs(distance - fitDistance) < 0.001;
    fitDistance = Math.hypot(1, focalLength / radius);
    maxDistance = Math.max(DIST_MAX, fitDistance * 1.25);
    controls.maxDistance = maxDistance + 0.7;
    // Screen-space line width needs drawing-buffer pixels, not CSS pixels.
    countries?.setResolution(w * pixelRatio, h * pixelRatio);
    if (wasFit) {
      settledDist = fitDistance;
      camera.position.setLength(settledDist);
      view.position.copy(camera.position);
    } else if (intro === 0) {
      // A saved view can be partway through the intro or beyond the new viewport's zoom stops.
      settledDist = THREE.MathUtils.clamp(camera.position.length(), DIST_MIN, maxDistance);
    }
    // Resizing cleared the canvas, and the next frame is one too late to not show it.
    if (drawn.length > 0) draw();
    wake();
  };

  /** The lift in force, eased toward the one asked for. */
  let lift = 0;
  /**
   * Moves the picture up without moving the camera, by asking for a window onto a taller one. The
   * projection matrix carries it, so names, rays and the auto-exposure all follow of themselves.
   */
  const applyLift = () => {
    if (lift === 0) view.clearViewOffset();
    else view.setViewOffset(viewW, viewH, 0, lift, viewW, viewH);
    view.updateProjectionMatrix();
    canvas.style.setProperty('--lift', `${lift}px`);
  };

  // --- drawing on demand -------------------------------------------------------------------------
  let raf = 0;
  /** True while the loop is asleep, when the time since the last frame means nothing. */
  let asleep = true;
  let last = 0;
  /** Bumped by whatever changes the picture without changing a number: a texture, new geometry. */
  let revision = 0;
  /** What the last picture was made of. */
  let drawn: number[] = [];
  const frames: ((dt: number) => void)[] = [];
  const wake = () => {
    raf ||= requestAnimationFrame(tick);
  };
  const draw = () => renderer.render(scene, view);

  /** Every number the picture depends on. Two equal lists are two identical pictures. */
  const ingredients = () => [
    revision,
    viewW,
    viewH,
    lift,
    ...view.position.toArray(),
    ...view.quaternion.toArray(),
    api.starAmount,
    Number(api.borders),
    Number(material.transparent),
    uniforms.uRampA.value.id,
    uniforms.uRampB.value.id,
    ...uniforms.uSea.value.toArray(),
    ...Object.values(uniforms).flatMap(({ value }) => (typeof value === 'number' ? [value] : [])),
  ];

  const settledDirection = new THREE.Vector3();
  const centre = () => vec3ToLonLat(settledDirection.copy(view.position).normalize());

  /** Distance for a zoom, 1 being the whole globe fitted. It is height above the ground that scales. */
  const distanceFor = (zoom: number) =>
    THREE.MathUtils.clamp(1 + (fitDistance - 1) / zoom, DIST_MIN, maxDistance);

  let elapsed = 0;
  let modeBlend = options.relative === false ? 0 : 1; // eased: 0 = absolute, 1 = relative
  const specs = fieldSpecs(field, field.meta.months);
  let spec = specs[options.field === 'daylight' ? 'daylight' : 'temperature'];
  let paletteBlend = 1; // eased 0→1 from paletteFrom to paletteTo
  const shown: TempWindow = { lo: spec.min, hi: spec.max };
  exposure.reset(spec);
  /** What the auto-exposure and the names were last worked out for. */
  let measured: number[] = [];

  const target: Globe = {
    month: options.month ?? 0,
    field: spec.id,
    get spec() {
      return spec;
    },
    relative: options.relative ?? true,
    palette: paletteTo.id,
    labels: options.labels ?? true,
    borders: options.borders ?? true,
    relief: options.relief ?? true,
    ocean: options.ocean ?? true,
    seaTone: initialSea,
    height: RELIEF_3D_ENABLED ? (options.height ?? false) : false,
    starAmount: options.starAmount ?? STARS_DEFAULT_AMOUNT,
    get window() {
      return shown;
    },
    get rampBlend() {
      return paletteBlend;
    },
    get palettePair() {
      return { from: paletteFrom, to: paletteTo };
    },
    get hover() {
      return hover;
    },
    get hoverClient() {
      return hoverClient;
    },
    place: options.place ?? null,
    alike: options.alike ?? false,
    lift: 0,
    readPin: false,
    get cameraPosition() {
      return camera.position;
    },
    get view() {
      const d = Math.max(camera.position.length(), 1.001);
      return { ...vec3ToLonLat(camera.position.clone().normalize()), zoom: (fitDistance - 1) / (d - 1) };
    },
    goTo({ lon, lat, zoom }) {
      intro = 1;
      if (zoom) camera.position.setLength(distanceFor(zoom));
      fly(lon, lat, FLIGHT_SECONDS);
    },
    turn(lon, lat) {
      // From where the last step was headed, or quick presses would each cut the one before short.
      const from = vec3ToLonLat(flight ? flight.to : camera.position.clone().normalize());
      fly(from.lon + lon, from.lat + lat, STEP_SECONDS);
    },
    locate({ lon, lat }) {
      lonLatToVec3(lon, lat, 1, pinPoint);
      // Past the horizon once the angle to the camera is wider than the tangent's.
      if (pinPoint.dot(view.position) < 1) return null;
      pinPoint.project(view);
      return { x: (pinPoint.x * 0.5 + 0.5) * viewW, y: (0.5 - pinPoint.y * 0.5) * viewH };
    },
    onPick: (fn) => void pickers.push(fn),
    onFrame: (fn) => void frames.push(fn),
    wake,
    setTerrain(terrain) {
      uniforms.uTerrain.value.dispose();
      uniforms.uTerrain.value = terrain.texture;
      revision++;
      wake();
    },
    setCountries(loaded) {
      countries = loaded;
      loaded.setExaggeration(uniforms.uExag.value);
      loaded.setResolution(viewW * pixelRatio, viewH * pixelRatio);
      scene.add(loaded.lines);
      labels = createLabels(container, loaded.anchors);
      revision++;
      wake();
    },
    zoom(direction) {
      intro = 1;
      if (direction === 'in') controls.dollyIn(0.84);
      else controls.dollyOut(0.84);
      wake();
    },
    resetView() {
      intro = 1;
      flight = null;
      distVel = polarVel = 0;
      // Flush any damping left by a flick before restoring the opening direction.
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = true;
      lonLatToVec3(OPENING_LON, OPENING_LAT, fitDistance, camera.position);
      controls.update();
      view.position.copy(camera.position);
      wake();
    },
    dispose() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      for (const [type, fn] of listeners) canvas.removeEventListener(type, fn);
      for (const type of wakers) canvas.removeEventListener(type, onInput);
      pin.remove();
      reticle.remove();
      controls.dispose();
      sphere.geometry.dispose();
      material.dispose();
      for (const tex of rampTextures.values()) tex.dispose();
      stars.dispose();
      labels?.dispose();
      countries?.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
  // Every setting is a plain property to the outside, and setting one to something new is all it
  // takes to be drawn: there is no second call to forget.
  const api = new Proxy(target, {
    set: (on, key, value) => {
      if (Reflect.get(on, key) !== value) wake();
      return Reflect.set(on, key, value);
    },
  });

  const fly = (lon: number, lat: number, seconds: number) => {
    // Short of the poles, where the camera has no way up and the spring would push it back anyway.
    const limit = 90 - THREE.MathUtils.radToDeg(POLAR_SOFT) - 0.5;
    const to = lonLatToVec3(lon, THREE.MathUtils.clamp(lat, -limit, limit), 1);
    intro = 1;
    flight = { from: camera.position.clone().normalize(), to, t: calm.matches ? 1 : 0, seconds };
    wake();
  };

  /** Moves toward a value by a fraction, and arrives instead of creeping up on it for ever. */
  const approach = (from: number, to: number, k: number) =>
    Math.abs(to - from) < 1e-3 ? to : from + (to - from) * k;

  const tick = (now: number) => {
    raf = 0;
    // Clamped because requestAnimationFrame is suspended while the tab is backgrounded, and the
    // first frame back would otherwise arrive with a dt of many seconds. The first frame after a
    // rest has no frame before it to measure from.
    const dt = asleep ? 1 / 60 : Math.min((now - last) / 1000, 0.1);
    last = now;
    const ease = 1 - Math.exp(-dt / MODE_TAU);

    // Palette changes start a fresh cross-fade from whatever is currently on screen.
    if (api.palette !== paletteTo.id) {
      paletteFrom = paletteBlend >= 1 ? paletteTo : paletteFrom;
      paletteTo = paletteById(api.palette);
      uniforms.uRampA.value = rampFor(paletteFrom);
      uniforms.uRampB.value = rampFor(paletteTo);
      uniforms.uDivergingA.value = paletteFrom.kind === 'diverging' ? 1 : 0;
      uniforms.uDivergingB.value = paletteTo.kind === 'diverging' ? 1 : 0;
      paletteBlend = 0;
    }
    paletteBlend = Math.min(1, paletteBlend + ease * (1 - paletteBlend) + dt * 0.35);
    uniforms.uRampBlend.value = paletteBlend;

    // A field change is discrete: swap the descriptor and let the auto-exposure snap rather than
    // ease, so the legend never labels a window that is half degrees and half hours.
    if (api.field !== spec.id) {
      spec = specs[api.field] ?? specs.temperature;
      api.field = spec.id;
      uniforms.uDaylight.value = spec.id === 'daylight' ? 1 : 0;
      exposure.reset(spec);
      shown.lo = spec.min;
      shown.hi = spec.max;
    }

    uniforms.uMonth.value = api.month;
    uniforms.uDecl.value = solarDeclination(monthToDayOfYear(api.month, field.meta.months));
    uniforms.uRelief.value = approach(uniforms.uRelief.value, api.relief ? 1 : 0, ease);
    uniforms.uOcean.value = approach(uniforms.uOcean.value, api.ocean ? 1 : 0, ease);
    if (uniforms.uTerrain.value.image.width > 1) {
      uniforms.uTerrainOn.value = approach(uniforms.uTerrainOn.value, 1, ease);
    }
    const ready = spec.id === 'daylight' || field.ready(api.month);
    uniforms.uReady.value = approach(uniforms.uReady.value, ready ? 1 : 0, ready ? ease : 1);

    // What the pinned place is like right now is what everywhere else is held against.
    const lit = api.alike && api.place !== null && ready;
    uniforms.uAlike.value = approach(uniforms.uAlike.value, lit ? 1 : 0, ease);
    if (lit) {
      const here = field.sampleAt(api.place!.lon, api.place!.lat, api.month);
      const daylight = spec.id === 'daylight';
      const range = spec.max - spec.min;
      const value = daylight ? dayLength(api.place!.lat, uniforms.uDecl.value) : here.celsius;
      uniforms.uAlikeAt.value = (value - spec.min) / range;
      uniforms.uAlikeTol.value = (daylight ? ALIKE_HOURS : ALIKE_CELSIUS) / range;
      uniforms.uAlikeLand.value = daylight ? -1 : Number(here.isLand);
    }
    // Blue and grey cross-fade into each other, but while the sea is still fully colour-mapped the
    // tone is snapped instead: fading the sea out while its destination drifts would show a colour
    // that is neither of the two on offer.
    seaTarget.fromArray(SEA_TONES[isSeaTone(api.seaTone) ? api.seaTone : 'blue']);
    if (uniforms.uOcean.value > 0.999) uniforms.uSea.value.copy(seaTarget);
    else if (uniforms.uSea.value.distanceTo(seaTarget) < 1e-3) uniforms.uSea.value.copy(seaTarget);
    else uniforms.uSea.value.lerp(seaTarget, ease);
    uniforms.uGlass.value = approach(uniforms.uGlass.value, api.seaTone === 'glass' ? 1 : 0, ease);
    // Blending both faces of the sphere is a second full pass over it, so the material only goes
    // two-sided while some glass is showing, or is about to.
    const glassy =
      (!api.ocean && api.seaTone === 'glass') ||
      uniforms.uGlass.value * (1 - uniforms.uOcean.value) > 0.002;
    if (material.transparent !== glassy) {
      material.transparent = glassy;
      material.side = glassy ? THREE.DoubleSide : THREE.FrontSide;
      material.needsUpdate = true;
    }
    const exag = api.height ? MAX_EXAGGERATION : 0;
    uniforms.uExag.value = Math.abs(exag - uniforms.uExag.value) < 1e-5 ? exag : uniforms.uExag.value + (exag - uniforms.uExag.value) * ease;
    // The outlines have to climb with the ground, or a raised Himalaya swallows the borders across
    // it. Only while the displacement is actually moving; `setExaggeration` no-ops once settled.
    countries?.setExaggeration(uniforms.uExag.value);
    stars.setAmount(api.starAmount);
    if (countries) {
      countries.lines.visible = api.borders;
      // White borders over a darkened globe would outshine the places that are lit.
      countries.setOpacity(1 - 0.55 * uniforms.uAlike.value);
    }

    if (flight) {
      flight.t = Math.min(1, flight.t + dt / flight.seconds);
      const k = flight.t * flight.t * (3 - 2 * flight.t);
      const angle = flight.from.angleTo(flight.to);
      const length = camera.position.length();
      if (angle > 1e-6) {
        camera.position
          .copy(flight.from)
          .multiplyScalar(Math.sin((1 - k) * angle))
          .addScaledVector(flight.to, Math.sin(k * angle))
          .setLength(length);
      }
      if (flight.t === 1) flight = null;
    }
    // The glide after a flick, as a fraction per sixtieth of a second. Without the exponent it is a
    // fraction per frame, and a 120 Hz screen stops the globe in half the time.
    controls.enableDamping = !calm.matches;
    controls.dampingFactor = 1 - (1 - 0.025) ** (dt * 60);
    controls.update();

    if (intro < 1) {
      intro = Math.min(1, intro + dt / INTRO_SECONDS);
      camera.position.setLength(settledDist * INTRO_FROM ** (1 - easeOutQuint(intro)));
      view.position.copy(camera.position);
    } else {
      // Rubber band. `over` is signed, so one expression handles both stops: positive pushes the
      // camera back out of the globe, negative pulls it back in from the void.
      const d = camera.position.length();
      const over = d < DIST_MIN ? DIST_MIN - d : d > maxDistance ? maxDistance - d : 0;
      const springD = calm.matches ? SPRING_D_CALM : SPRING_D;
      if (over !== 0 || Math.abs(distVel) > 1e-4) {
        distVel += (over * SPRING_K - distVel * springD) * dt;
        camera.position.setLength(
          THREE.MathUtils.clamp(d + distVel * dt, controls.minDistance, controls.maxDistance),
        );
      }

      // And at the poles. Unlike the distance, this turns the camera, so it has to be re-aimed.
      orbit.setFromVector3(camera.position);
      const lo = POLAR_SOFT;
      const hi = Math.PI - POLAR_SOFT;
      const overPhi = orbit.phi < lo ? lo - orbit.phi : orbit.phi > hi ? hi - orbit.phi : 0;
      if (overPhi !== 0 || Math.abs(polarVel) > 1e-4) {
        polarVel += (overPhi * SPRING_K - polarVel * springD) * dt;
        orbit.phi = THREE.MathUtils.clamp(
          orbit.phi + polarVel * dt,
          POLAR_HARD,
          Math.PI - POLAR_HARD,
        );
        camera.position.setFromSpherical(orbit);
        camera.lookAt(controls.target);
      }

      // Interpolate in log distance like the intro, with the same glide at any frame rate.
      const ratio = view.position.length() / camera.position.length();
      view.position.copy(camera.position);
      if (Math.abs(ratio - 1) > 1e-4 && !calm.matches) view.position.multiplyScalar(ratio ** Math.exp(-dt / ZOOM_TAU));
    }
    view.quaternion.copy(camera.quaternion);
    view.updateMatrixWorld();

    const toGo = api.lift - lift;
    const nextLift = calm.matches || Math.abs(toGo) < 0.25 ? api.lift : lift + toGo * (1 - Math.exp(-dt / LIFT_TAU));
    if (nextLift !== lift) {
      lift = nextLift;
      applyLift();
    }

    modeBlend = approach(modeBlend, api.relative ? 1 : 0, ease);

    // Skip the measurement only when relative mode is both off and fully faded out; keeping it
    // running the instant the toggle flips means the window is already converging as it fades in.
    // And skip it when it has settled on a view that has not moved since: 1344 rays to learn nothing.
    const seen = [...view.position.toArray(), lift, viewW, viewH, api.month, Number(api.ocean), Number(ready), Number(spec.id === 'daylight')];
    const moved = seen.some((v, i) => Math.abs(v - (measured[i] ?? Infinity)) > 1e-6);
    if (moved) measured = seen;
    const metering = ready && (modeBlend > 0 || api.relative);
    if (modeBlend > 0 || api.relative) {
      if (metering && (moved || !exposure.settled)) exposure.update(view, api.month, dt, spec, !api.ocean);
      const { lo, hi } = exposure.window;
      shown.lo = spec.min + (lo - spec.min) * modeBlend;
      shown.hi = spec.max + (hi - spec.max) * modeBlend;
    } else {
      shown.lo = spec.min;
      shown.hi = spec.max;
    }

    const fullSpan = spec.max - spec.min;
    uniforms.uLo.value = (shown.lo - spec.min) / fullSpan;
    uniforms.uHi.value = (shown.hi - spec.min) / fullSpan;
    uniforms.uZero.value = zeroPosition(shown.lo, shown.hi, spec.pivot);

    const radius = Math.round(focalLength / Math.sqrt(view.position.lengthSq() - 1));
    labels?.update(view, viewW, viewH, viewH / 2 - lift, radius, api.labels);

    const spot = api.place && target.locate(api.place);
    pin.dataset.on = String(spot !== null && api.place !== null);
    if (spot) pin.style.transform = `translate(${spot.x.toFixed(1)}px, ${spot.y.toFixed(1)}px)`;

    hover = null;
    if (aiming === 'cursor') hover = pointAt(pointer);
    else if (aiming === 'centre') {
      hover = centre();
      hoverClient.x = viewW / 2;
      hoverClient.y = viewH / 2 - lift;
    }
    // Also with the mouse out over the sky, where it is not reading anything itself.
    if (!hover && api.readPin && spot) {
      hover = api.place;
      hoverClient.x = spot.x;
      hoverClient.y = spot.y;
    }
    reticle.dataset.on = String(aiming === 'centre');
    if (aiming === 'centre') reticle.style.transform = `translate(${hoverClient.x}px, ${hoverClient.y}px)`;

    // The halo is behind the canvas pixels, never blended into the data ramp.
    if (radius !== skyRadius) {
      skyRadius = radius;
      canvas.style.setProperty('--radius', `${radius}px`);
    }

    // The stars twinkle while the picture is moving anyway and hold still when it is not. Keeping a
    // whole globe redrawn sixty times a second for a flicker of a seventh, once every ten seconds,
    // was most of what this page used to cost.
    const made = ingredients();
    const changed = made.length !== drawn.length || made.some((v, i) => v !== drawn[i]);
    if (changed) {
      drawn = made;
      if (!calm.matches) elapsed += dt;
      stars.update(elapsed);
      draw();
    }

    asleep = false;
    for (const fn of frames) fn(dt);
    if (changed || intro < 1 || flight || (metering && !exposure.settled)) wake();
    asleep = raf === 0;
  };

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  if (options.view) {
    const { lon, lat, zoom } = options.view;
    settledDist = distanceFor(zoom ?? 1);
    lonLatToVec3(lon, lat, settledDist, camera.position);
    view.position.copy(camera.position);
  }
  field.onMonth(wake);

  return api;
};
