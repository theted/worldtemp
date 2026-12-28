import './style.css';
import { loadField, loadMeta } from './field';
import { initDataCache } from './cache';
import { createDecoder } from './decode';
import { createGlobe, RELIEF_3D_ENABLED, type Globe } from './globe';
import { loadTerrain } from './terrain';
import { loadElevation } from './elevation';
import { loadCountries } from './countries';
import { mountUi, type UiHandle } from './ui';
import { dateToMonth, monthToDateLabel, today } from './calendar';
import { readLink, writeLink } from './place';
import { loadState, saveState, todayStamp } from './persist';

const root = document.getElementById('app')!;
const TITLE = document.title;

/** Says what went wrong, and offers the one thing that can help. */
const fail = (error: unknown) => {
  console.error(error);
  const splash = document.createElement('div');
  splash.className = 'splash';
  splash.setAttribute('role', 'alert');
  splash.innerHTML = `<p class="brand">Worldtemp</p>
    <p>The temperatures did not load. Check your connection and try again.</p>
    <button type="button" class="panel splash__again">Try again</button>
    <p class="splash__detail"></p>`;
  splash.querySelector('.splash__detail')!.textContent = String(error);
  splash.querySelector('button')!.addEventListener('click', () => location.reload());
  root.replaceChildren(splash);
};

/** How long after the last change the session state is written back, in ms. */
const SAVE_DELAY = 900;

/**
 * Mirrors the globe's and the console's state into localStorage, and a pinned place into the
 * address bar.
 *
 * Driven by the globe's own frames rather than by every change: the camera moves continuously while
 * you orbit, so there is no discrete "changed" moment to hook, and writing on every frame would be
 * absurd. Frames stop when nothing moves, and then so does this.
 *
 * The address carries a view only while a place is pinned. Without one the plain address keeps its
 * meaning: today, wherever you left the globe.
 */
const startPersisting = (globe: Globe, ui: UiHandle, months: number, labels: string[]) => {
  let lastSerialised = '';
  let timer = 0;

  const snapshot = () => ({
    camera: globe.cameraPosition.toArray() as [number, number, number],
    month: globe.month,
    savedOn: todayStamp(),
    relative: globe.relative,
    palette: globe.palette,
    labels: globe.labels,
    borders: globe.borders,
    relief: globe.relief,
    ocean: globe.ocean,
    seaTone: globe.seaTone,
    starAmount: globe.starAmount,
    height: globe.height,
    field: globe.field,
    place: globe.place,
    alike: globe.alike,
    speed: ui.speed,
  });

  const syncAddress = () => {
    const { place, month, field, alike, view } = globe;
    const hash = place ? writeLink({ place, month, field, alike, view }, months) : '';
    if (hash !== location.hash && (hash || location.hash.startsWith('#place='))) {
      history.replaceState(null, '', hash || location.pathname + location.search);
    }
    const title = place ? `${ui.placeName || 'Pinned'}, ${monthToDateLabel(month, months, labels)} | Worldtemp` : TITLE;
    if (document.title !== title) document.title = title;
  };

  const flush = () => {
    clearTimeout(timer);
    timer = 0;
    // The year going by is not somewhere to come back to, and browsers ration address changes.
    if (!ui.playing) syncAddress();
    const state = snapshot();
    const serialised = JSON.stringify(state);
    if (serialised === lastSerialised) return;
    lastSerialised = serialised;
    saveState(state);
  };

  globe.onFrame(() => {
    timer ||= window.setTimeout(flush, SAVE_DELAY);
  });
  // pagehide fires on close and on mobile backgrounding, where an unload handler would not.
  addEventListener('pagehide', flush);
  return flush;
};

/** Asked before the renderer is built, which would throw, and before the scenery is downloaded. */
const hasWebGL2 = (): boolean => {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
};

const start = async () => {
  // The manifest first, because it names the cache generation everything else is fetched through.
  const meta = await loadMeta();
  // A manifest from before the terrain and elevation layers is the likeliest way to arrive here
  // broken, and reading `undefined.width` three lines later says nothing about why. Named fields,
  // named fix.
  for (const key of ['terrain', 'elevation', 'version'] as const) {
    if (!meta[key]) throw new Error(`meta.json has no "${key}" — re-run \`npm run data\``);
  }
  const { months, monthLabels } = meta;

  const saved = loadState();
  const link = readLink(location.hash, months);
  // A month scrubbed on an earlier day is stale — this is a climatology, and the natural entry
  // point is the season you are actually in. Reloading the same day keeps exactly where you were,
  // and a link keeps the date it was made for.
  const sameDay = saved?.savedOn === todayStamp();
  const month = link?.month ?? (sameDay ? saved?.month : undefined) ?? dateToMonth(today(), months);

  const caching = initDataCache(meta.version);
  const decode = createDecoder(meta.version);
  const field = await loadField(meta, decode, month);

  if (!hasWebGL2()) {
    const { showFlatMap } = await import('./flat');
    showFlatMap(root, field, month);
    return;
  }

  const elevation = RELIEF_3D_ENABLED
    ? await loadElevation(meta.elevation.width, meta.elevation.height, decode)
    : undefined;
  const globe = createGlobe(root, field, {
    camera: saved?.camera,
    relative: saved?.relative,
    palette: saved?.palette,
    labels: saved?.labels,
    borders: saved?.borders,
    relief: saved?.relief,
    ocean: saved?.ocean,
    seaTone: saved?.seaTone,
    // Speed and stars are preferences rather than positions, so unlike the month they survive the
    // day rolling over: you set "slow" once because that is how you like to watch it.
    starAmount: saved?.starAmount,
    height: saved?.height,
    month,
    field: link?.field ?? saved?.field,
    place: link?.place ?? saved?.place,
    alike: link ? link.alike : saved?.alike,
    view: link ? (link.view ?? link.place) : undefined,
    elevation,
  });

  const ui = mountUi(root, globe, field, {
    speed: saved?.speed,
    copyLink: async () => {
      flush();
      try {
        await navigator.clipboard.writeText(location.href);
        return true;
      } catch {
        return false;
      }
    },
  });
  const flush = startPersisting(globe, ui, months, monthLabels);
  root.querySelector('.splash')?.remove();

  addEventListener('hashchange', () => {
    const next = readLink(location.hash, months);
    if (next) ui.open(next);
  });

  // The scenery comes last. None of it changes a number, so the first picture does not wait for it.
  caching
    .then(() => loadCountries(elevation?.sampleAt))
    .then((countries) => {
      globe.setCountries(countries);
      ui.setNames(countries.nameAt);
    })
    .catch((err) => console.error('country layer failed to load', err));
  loadTerrain(meta.terrain.width, meta.terrain.height, decode)
    .then(globe.setTerrain)
    .catch((err) => console.error('relief failed to load', err));
};

start().catch(fail);
