import type { Field } from './field';
import type { NameAt } from './countries';
import { seaToneCss, RELIEF_3D_ENABLED, type Globe, type SeaTone } from './globe';
import { monthToDayOfYear, monthToDateLabel, dateToMonth } from './calendar';
import { formatCelsius } from './fields';
import { createPinned } from './pinned';
import type { Place, Shared } from './place';
import { rampCss, blendedCss, zeroPosition, PALETTES, paletteById } from './ramp';
import { formatLonLat } from './geo';
import { starCount } from './stars';
import { sunTimes, formatClock, formatDuration } from './sun';

/**
 * Chrome around the globe: title, legend, transport, settings popover, and the hover readout.
 *
 * Every colour shown here comes from `ramp.ts`, the same module the shader samples, so the legend
 * is guaranteed to describe the picture rather than merely resemble it. That matters more now the
 * scale can move and the palette can change: with a relative window the legend's *numbers* are the
 * only thing telling you what a colour means.
 *
 * The stateful controls — segmented groups, toggle pills, palette swatches — carry their state in
 * `aria-pressed` and let `style.css` do the painting. That keeps one fact in one place: there is no
 * class string to forget to update alongside the attribute, and the accessible state and the
 * visible state cannot drift apart.
 */

/** Seconds for playback to traverse the full year at 1×. */
const YEAR_SECONDS = 12;

/** Slider resolution: hundredths of a month, fine enough that scrubbing reads as continuous. */
const STEPS_PER_MONTH = 100;

/**
 * Playback speed runs on a log scale, ±2 octaves around 1×, so the slider spans a quarter speed to
 * quadruple and — the point of the exercise — puts 1× exactly in the middle. On a linear mapping
 * the neutral speed would sit a fifth of the way along and the whole upper half would be "faster
 * than you ever want"; here half and double are the same distance from centre, which is how rate
 * is actually perceived.
 */
const SPEED_STEPS = 100;
const SPEED_OCTAVES = 2;
const SPEED_MID = SPEED_STEPS / 2;
/** Slider units either side of centre that snap to exactly 1× — a detent you can feel. */
const SPEED_SNAP = 2;

const speedFromSlider = (v: number) => 2 ** (((v - SPEED_MID) / SPEED_MID) * SPEED_OCTAVES);
const sliderFromSpeed = (s: number) =>
  Math.round(SPEED_MID + (Math.log2(s) / SPEED_OCTAVES) * SPEED_MID);

const SPEED_MIN = speedFromSlider(0);
const SPEED_MAX = speedFromSlider(SPEED_STEPS);

/** Slider resolution for the amount of stars. The squaring to a count happens in `stars.ts`. */
const STAR_STEPS = 100;

const INTRO_MS = 3600;
const IDLE_MS = 2600;
const REVEAL_MARGIN = 56;

/** What `mountUi` hands back, so the caller can persist what the UI owns. */
export interface UiHandle {
  /** Current playback multiplier. */
  readonly speed: number;
  /** True while the year is playing, when the date is nobody's choice yet. */
  readonly playing: boolean;
  /** What the pinned place is called, or an empty string. */
  readonly placeName: string;
  /** Hands over the borders' names once they are in. */
  setNames(nameAt: NameAt): void;
  /** Shows what a link asks for. */
  open(shared: Shared): void;
}

export interface UiInitial {
  speed?: number | undefined;
  /** Puts the current view in the address bar and on the clipboard; false if the latter failed. */
  copyLink(): Promise<boolean>;
}

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  html = '',
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (html) node.innerHTML = html;
  return node;
};

/** A button whose only state is `aria-pressed`; everything visual follows from that. */
const toggle = (className: string, label: string, title?: string): HTMLButtonElement => {
  const b = el('button', className, label);
  b.type = 'button';
  b.setAttribute('aria-pressed', 'false');
  if (title) b.title = title;
  return b;
};

const icon = (paths: string) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

const iconButton = (label: string, paths: string) => {
  const button = el('button', 'icon-btn', icon(paths));
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  return button;
};

export const mountUi = (
  root: HTMLElement,
  globe: Globe,
  field: Field,
  initial: UiInitial,
): UiHandle => {
  const { meta } = field;
  const months = meta.months;

  // ------------------------------------------------------------------------------------------
  // masthead
  // ------------------------------------------------------------------------------------------
  const header = el('header', 'masthead');
  const brand = el('div', 'brand chrome');
  const mastheadSub = el('p');
  const title = el('div', '', '<h1>Worldtemp</h1>');
  title.appendChild(mastheadSub);
  brand.appendChild(title);
  header.appendChild(brand);
  root.appendChild(header);

  // ------------------------------------------------------------------------------------------
  // hover readout
  // ------------------------------------------------------------------------------------------
  const tip = el('div', 'panel pointer-events-none absolute z-20 hidden rounded-2xl px-4 py-3');
  // It follows the cursor, which a screen reader does not have; the live region speaks instead.
  tip.setAttribute('aria-hidden', 'true');
  const tipTemp = el('div', 'flex items-baseline gap-2');
  const tipSwatch = el(
    'span',
    'inline-block size-2.5 shrink-0 rounded-[3px] ring-1 ring-inset ring-white/20',
  );
  const tipValue = el('span', 'text-xl font-semibold leading-none tabular-nums');
  tipTemp.append(tipSwatch, tipValue);
  const tipKind = el('div', 'label mt-1.5');
  const tipCoords = el('div', 'mt-1 font-mono text-xs text-haze');

  // The sun block is ruled off: temperature is measured data, the sun times are computed geometry,
  // and the reader should be able to see at a glance that they come from different places.
  const tipSun = el('div', 'mt-2 border-t border-edge pt-2');
  const tipSunTimes = el('div', 'flex items-baseline gap-3 text-sm tabular-nums');
  const tipRise = el('span');
  const tipSet = el('span');
  tipSunTimes.append(tipRise, tipSet);
  const tipDaylight = el('div', 'label mt-1');
  tipSun.append(tipSunTimes, tipDaylight);

  tip.append(tipTemp, tipKind, tipCoords, tipSun);
  root.appendChild(tip);

  // ------------------------------------------------------------------------------------------
  // settings popover
  // ------------------------------------------------------------------------------------------

  /**
   * A segmented control: mutually exclusive options with one indicator that slides between them.
   * The indicator is positioned from the pressed button's box, so the markup stays the source of
   * truth for both geometry and state.
   */
  const segmented = (
    defs: readonly { id: string; label: string; title?: string }[],
  ): { root: HTMLElement; btns: { id: string; el: HTMLButtonElement }[] } => {
    const wrap = el('div', 'seg');
    const thumb = el('div', 'seg__thumb');
    wrap.appendChild(thumb);
    const btns = defs.map((d) => {
      const b = toggle('seg__btn', d.label, d.title);
      wrap.appendChild(b);
      return { id: d.id, el: b };
    });
    return { root: wrap, btns };
  };

  const layoutSeg = (seg: HTMLElement) => {
    const thumb = seg.querySelector<HTMLElement>('.seg__thumb');
    const active = seg.querySelector<HTMLElement>('.seg__btn[aria-pressed="true"]');
    if (!thumb || !active) return;
    thumb.style.left = `${active.offsetLeft}px`;
    thumb.style.width = `${active.offsetWidth}px`;
  };

  const thermometer = icon(
    '<path d="M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0ZM12 10v8"/><circle cx="12" cy="17.8" r="1.2"/>',
  );
  const sunIcon = icon(`<circle cx="12" cy="12" r="4"/>
    <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>`);
  const fieldSeg = segmented([
    { id: 'temperature', label: `${thermometer}Temperature`, title: 'Average monthly temperature (D)' },
    { id: 'daylight', label: `${sunIcon}Daylight`, title: 'Hours of daylight (D)' },
  ]);
  fieldSeg.root.classList.add('fields', 'panel', 'chrome');
  header.appendChild(fieldSeg.root);
  const modeSeg = segmented([
    { id: 'absolute', label: 'absolute', title: 'pin the scale to the full range  (R)' },
    { id: 'relative', label: 'relative', title: 'scale to what is on screen  (R)' },
  ]);
  // The sea is one decision with three answers rather than a switch plus a tone setting: a tone
  // control that did nothing whenever the switch was on would be worse than no control.
  const seaSeg = segmented([
    { id: 'mapped', label: 'mapped', title: 'colour-map the sea  (O)' },
    { id: 'blue', label: 'blue', title: 'flat sea blue  (O)' },
    { id: 'grey', label: 'grey', title: 'flat neutral grey  (O)' },
    { id: 'glass', label: 'glass', title: 'see-through sea  (O)' },
  ]);

  const settings = el(
    'div',
    // Capped to the viewport and scrolled within: with the about block at the bottom it is taller
    // than a landscape phone, and a popover that runs off the screen hides its own last section.
    'panel pop absolute right-0 top-full mt-3 rounded-2xl p-5 overflow-y-auto overscroll-contain',
  );
  settings.dataset.open = 'false';

  // Palettes show their own ramp. A row of words asks you to remember what "viridis" looks like;
  // a row of gradients simply tells you, using the very stops the shader will sample.
  const paletteRow = el('div', 'mt-2 grid grid-cols-4 gap-x-2.5 gap-y-3');
  const paletteBtns = PALETTES.map((p) => {
    const b = toggle('pal', '', p.label);
    b.innerHTML = `<span class="pal__bar"></span><span class="pal__name">${p.label}</span>`;
    const bar = b.querySelector<HTMLElement>('.pal__bar')!;
    // A diverging ramp is drawn about its own midpoint here: the swatch describes the palette,
    // not the current window, so pinning it to wherever 0 °C happens to fall would mislead.
    bar.style.background = rampCss(p, 0.5);
    b.addEventListener('click', () => setPalette(p.id));
    paletteRow.appendChild(b);
    return { id: p.id, el: b };
  });

  // Playback rate lives with settings rather than taking space from the continuous scrubber.
  const speedRow = el('div', 'mt-2 flex items-center gap-3');
  const speedWrap = el('div', 'min-w-0 flex-1');
  const speedInput = el('input', 'scrub scrub--mini');
  speedInput.type = 'range';
  speedInput.min = '0';
  speedInput.max = String(SPEED_STEPS);
  speedInput.step = '1';
  speedInput.title = 'playback speed  ( [ and ] )';
  speedInput.setAttribute('aria-label', 'playback speed');
  speedWrap.appendChild(speedInput);
  const speedBig = el(
    'div',
    'w-[3.1rem] shrink-0 text-right text-[11px] leading-none tabular-nums text-chalk/90',
  );
  speedRow.append(speedWrap, speedBig);

  // A slider rather than a switch: zero is still "off", and everything above it is a matter of taste.
  const starsRow = el('div', 'mt-2 flex items-center gap-3');
  const starsWrap = el('div', 'min-w-0 flex-1');
  const starsInput = el('input', 'scrub scrub--mini');
  starsInput.type = 'range';
  starsInput.min = '0';
  starsInput.max = String(STAR_STEPS);
  starsInput.step = '1';
  starsInput.title = 'how many stars';
  starsInput.setAttribute('aria-label', 'amount of stars');
  starsWrap.appendChild(starsInput);
  const starsBig = el(
    'div',
    'w-[3.1rem] shrink-0 text-right text-[11px] leading-none tabular-nums text-chalk/90',
  );
  starsRow.append(starsWrap, starsBig);

  const showRow = el('div', 'mt-2 flex flex-wrap gap-1.5');
  // The 3-D layer is offered only when the sphere was actually built with the vertices to displace;
  // a control that cannot do anything is worse than no control.
  const layerDefs = (
    [
      { key: 'labels', label: 'names', title: 'country names  (L)' },
      { key: 'borders', label: 'borders', title: 'country borders  (B)' },
      { key: 'relief', label: 'relief', title: 'shaded relief' },
      ...(RELIEF_3D_ENABLED ? [{ key: 'height', label: '3d', title: 'displace by elevation  (H)' } as const] : []),
    ] as const
  ).slice() as readonly {
    key: 'labels' | 'borders' | 'relief' | 'height';
    label: string;
    title: string;
  }[];
  const layerBtns = layerDefs.map((d) => {
    const b = toggle('chip', d.label, d.title);
    b.addEventListener('click', () => setLayer(d.key, !globe[d.key]));
    showRow.appendChild(b);
    return { key: d.key, el: b };
  });

  // Attribution lives with the settings rather than over the globe. It is read once, if at all,
  // and as a block of grey type in the corner it competed with the picture for the whole visit.
  const about = el('div', 'mt-2 text-xs leading-relaxed text-haze');
  about.innerHTML = `
    <p>Average monthly temperature and hours of daylight, month by month through the year. All data
    is served from the page itself; once it has loaded, nothing more is fetched.</p>
    <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2">
      ${meta.sources
        .map(
          (s) => `<dt class="capitalize">${s.layer}</dt>
            <dd class="text-chalk">${s.name} <span class="whitespace-nowrap">${s.period}</span>
              <span class="block text-haze">${s.quantity}</span></dd>`,
        )
        .join('')}
    </dl>`;

  /** A titled block. Ruled off from the one above, so the groups read as groups. */
  const section = (title: string, body: HTMLElement) => {
    const wrap = el('div', 'mt-4 border-t border-edge/60 pt-4 first:mt-0 first:border-0 first:pt-0');
    wrap.append(el('div', 'label', title), body);
    return wrap;
  };
  const row = (child: HTMLElement) => {
    const r = el('div', 'mt-2 flex');
    r.appendChild(child);
    return r;
  };

  settings.append(
    section('Colour scale', row(modeSeg.root)),
    section('Palette', paletteRow),
    section('Ocean', row(seaSeg.root)),
    section('Map layers', showRow),
    section('Playback speed', speedRow),
    section('Stars', starsRow),
    section('About the data', about),
  );

  // --- settings button, top right ---------------------------------------------------------------
  const btnGear = iconButton('Settings', `<path d="M3 7h3m6 0h9M3 17h9m6 0h3"/>
    <circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>`);
  btnGear.classList.add('panel', 'chrome', 'settings-btn');
  btnGear.appendChild(el('span', '', 'Settings'));
  btnGear.setAttribute('aria-expanded', 'false');

  const expand = '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>';
  const collapse = '<path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5"/>';
  const focus = iconButton('Focus mode', expand);
  focus.classList.add('panel', 'focus-btn');
  focus.setAttribute('aria-pressed', 'false');
  const gearWrap = el('div', 'tools');
  gearWrap.append(btnGear, settings, focus);
  header.appendChild(gearWrap);

  const zoom = el('div', 'panel zoom chrome');
  const zoomIn = iconButton('Zoom in', '<path d="M5 12h14M12 5v14"/>');
  const zoomOut = iconButton('Zoom out', '<path d="M5 12h14"/>');
  const reset = iconButton('Reset view', `<circle cx="12" cy="12" r="7.5"/>
    <path d="M12 2v4m0 12v4M2 12h4m12 0h4"/><circle cx="12" cy="12" r="1"/>`);
  zoomIn.addEventListener('click', () => globe.zoom('in'));
  zoomOut.addEventListener('click', () => globe.zoom('out'));
  reset.addEventListener('click', () => globe.resetView());
  zoom.append(zoomIn, zoomOut, reset);
  root.appendChild(zoom);

  // ------------------------------------------------------------------------------------------
  // scale and timeline
  // ------------------------------------------------------------------------------------------
  const legendCap = el('div', 'legend-cap');
  const legendField = el('span');
  const legendNote = el('span');
  legendCap.append(legendField, legendNote);

  // --- legend bar -------------------------------------------------------------------------------
  const legend = el('div', 'panel legend chrome');
  const barWrap = el('div', 'ramp');
  const barFrom = el('div', 'absolute inset-0');
  const barTo = el('div', 'absolute inset-0');
  // `difference` blending keeps the 0 °C marker visible against every palette, light or dark.
  const zeroMark = el('div', 'pivot bg-white opacity-0 mix-blend-difference');
  barWrap.append(barFrom, barTo, zeroMark);

  const ticks = el('div', 'ticks');
  const TICK_POS = [0, 0.25, 0.5, 0.75, 1];
  const tickEls = TICK_POS.map((pos) => {
    const t = el('span');
    t.style.setProperty('--pos', `${pos * 100}%`);
    ticks.appendChild(t);
    return t;
  });
  const zeroLabel = el('span', 'font-bold opacity-0');
  ticks.appendChild(zeroLabel);

  legend.append(legendCap, barWrap, ticks);

  // --- transport --------------------------------------------------------------------------------
  const transport = el('div', 'panel timeline chrome');
  const playback = el('div', 'playback');
  const prev = iconButton('Previous month', '<path d="m15 6-6 6 6 6"/>');
  const next = iconButton('Next month', '<path d="m9 6 6 6-6 6"/>');

  // The one filled element on the page. Everything else in the chrome is an outline or a hairline,
  // which leaves exactly one thing reading as *the* thing to press.
  const play = el('button', 'play');
  play.type = 'button';
  playback.append(prev, play, next);

  const ICON_PLAY = `<svg viewBox="0 0 16 16" class="size-3.5 translate-x-px" fill="currentColor"><path d="M4 2.5v11l9-5.5z"/></svg>`;
  const ICON_PAUSE = `<svg viewBox="0 0 16 16" class="size-3.5" fill="currentColor"><rect x="4" y="2.5" width="3" height="11" rx="1"/><rect x="9" y="2.5" width="3" height="11" rx="1"/></svg>`;

  const scrubWrap = el('div', 'year');
  const scrub = el('input', 'scrub');
  scrub.type = 'range';
  // The date display rounds to the nearest day. Split the slider halfway between 31 Dec and 1 Jan.
  const newYear = dateToMonth(new Date(Date.UTC(2001, 0, 1)), months);
  const lastDay = dateToMonth(new Date(Date.UTC(2001, 11, 31)), months);
  const start = Math.ceil(((lastDay + newYear) / 2 - months) * STEPS_PER_MONTH);
  const yearSteps = months * STEPS_PER_MONTH;
  scrub.min = String(start);
  scrub.max = String(start + yearSteps - 1);
  scrub.step = '1';
  scrub.value = '0';
  scrub.setAttribute('aria-label', 'month of year');

  const monthMarks = el('div', 'months');
  const marks = meta.monthLabels.map((label, i) => {
    const mark = el('button', '', label);
    mark.type = 'button';
    mark.style.left = `${((i * STEPS_PER_MONTH - start) / (yearSteps - 1)) * 100}%`;
    mark.addEventListener('click', () => seek(i));
    monthMarks.appendChild(mark);
    return mark;
  });
  scrubWrap.append(scrub, monthMarks);

  const dateOut = el('div', 'date');
  const dateBig = el('div', 'tabular-nums');
  const dateSub = el('div', 'label');
  dateOut.append(dateBig, dateSub);

  // --- the pinned place -------------------------------------------------------------------------
  const along = (month: number) =>
    ((((month * STEPS_PER_MONTH - start) % yearSteps) + yearSteps) % yearSteps) / (yearSteps - 1);
  const monthAt = (x: number) => (start + x * (yearSteps - 1)) / STEPS_PER_MONTH;
  const pinned = createPinned(
    globe,
    field,
    { months, labels: meta.monthLabels, along, monthAt, ends: [monthAt(0), monthAt(1)] },
    {
      seek: (month) => seek(Math.round(month * STEPS_PER_MONTH) / STEPS_PER_MONTH),
      close: () => setPlace(null),
      link: initial.copyLink,
      alike: (on) => setAlike(on),
    },
    iconButton,
  );

  transport.append(playback, dateOut, scrubWrap);
  root.append(legend, transport);

  /** Where the pinned place stands on the legend. */
  const here = el('div', 'here');
  barWrap.appendChild(here);

  // Everything that changes without the focus moving to it, said once it has stopped changing.
  const live = el('p', 'sr-only');
  live.setAttribute('role', 'status');
  root.appendChild(live);
  let sayTimer: number;
  const say = (text: () => string, delay = 500) => {
    clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => (live.textContent = text()), delay);
  };

  // ------------------------------------------------------------------------------------------
  // behaviour
  // ------------------------------------------------------------------------------------------
  let playing = false;
  let speed = 1;
  let nameAt: NameAt | null = null;

  /** A temperature or a day length at a point, as the globe is showing it now. */
  const readingAt = ({ lon, lat }: Place) => {
    if (globe.spec.id === 'daylight') {
      return globe.spec.headline(sunTimes(lat, monthToDayOfYear(globe.month, months)).daylight);
    }
    return field.ready(globe.month)
      ? globe.spec.headline(field.sampleAt(lon, lat, globe.month).celsius)
      : 'still loading';
  };

  const setMonth = (m: number) => {
    const wrapped = ((m % months) + months) % months;
    globe.month = wrapped;
    field.want(wrapped);
    const step = (Math.round(wrapped * STEPS_PER_MONTH) - start) % yearSteps;
    scrub.value = String(step + start);
    scrub.style.setProperty('--progress', `${(step / (yearSteps - 1)) * 100}%`);
    const date = monthToDateLabel(wrapped, months, meta.monthLabels);
    if (dateBig.textContent !== date) {
      dateBig.textContent = date;
      for (const mark of marks) {
        mark.setAttribute('aria-current', date.endsWith(` ${mark.textContent}`) ? 'date' : 'false');
      }
    }
    if (!playing) scrub.setAttribute('aria-valuetext', spokenDate());
  };

  /** The date, and what it is like at the pinned place, if there is one. */
  const spokenDate = () =>
    globe.place ? `${dateBig.textContent}, ${readingAt(globe.place)} in ${pinned.name || 'the pinned place'}` : dateBig.textContent!;

  const setPlaying = (on: boolean) => {
    playing = on;
    play.innerHTML = on ? ICON_PAUSE : ICON_PLAY;
    play.setAttribute('aria-label', on ? 'pause' : 'play');
    play.title = on ? 'Pause (Space)' : 'Play (Space)';
    globe.wake();
  };

  const seek = (month: number) => {
    setPlaying(false);
    setMonth(month);
    // The slider reads out its own value; the arrows, the month names and the keys have none.
    if (document.activeElement !== scrub) say(spokenDate);
  };

  /**
   * `fromSlider` says the input element already holds the value, so writing it back would fight
   * the pointer mid-drag on engines that clamp during input.
   */
  const setSpeed = (value: number, fromSlider = false) => {
    speed = Math.min(Math.max(value, SPEED_MIN), SPEED_MAX);
    // Always two decimals: the readout is an instrument, and a number that changes width as it
    // ticks is the one thing tabular figures exist to prevent.
    speedBig.textContent = `${speed.toFixed(2)}×`;
    globe.wake();
    if (!fromSlider) speedInput.value = String(sliderFromSpeed(speed));
  };

  const readSpeedSlider = () => {
    let v = Number(speedInput.value);
    // A detent at the centre: without it, landing on exactly 1× by dragging is luck.
    if (Math.abs(v - SPEED_MID) <= SPEED_SNAP) {
      v = SPEED_MID;
      speedInput.value = String(v);
    }
    setSpeed(speedFromSlider(v), true);
  };

  const nudgeSpeed = (steps: number) => {
    speedInput.value = String(Math.min(Math.max(Number(speedInput.value) + steps, 0), SPEED_STEPS));
    readSpeedSlider();
  };

  const setField = (id: 'temperature' | 'daylight') => {
    globe.field = id;
    const day = id === 'daylight';
    for (const b of fieldSeg.btns) b.el.setAttribute('aria-pressed', String(b.id === id));
    layoutSeg(fieldSeg.root);
    dateSub.textContent = day ? 'astronomy' : 'climatology';
    scrub.setAttribute('aria-valuetext', spokenDate());
    legendField.textContent = day ? 'Hours' : '°C';
    mastheadSub.textContent = day ? 'Hours of daylight' : 'Average monthly temperature';
  };

  const setRelative = (on: boolean) => {
    globe.relative = on;
    const id = on ? 'relative' : 'absolute';
    for (const b of modeSeg.btns) b.el.setAttribute('aria-pressed', String(b.id === id));
    layoutSeg(modeSeg.root);
    legendNote.textContent = on ? 'Relative' : 'Absolute';
  };

  const setPalette = (id: string) => {
    globe.palette = id;
    for (const b of paletteBtns) b.el.setAttribute('aria-pressed', String(b.id === id));
  };

  const setLayer = (key: 'labels' | 'borders' | 'relief' | 'height', on: boolean) => {
    globe[key] = on;
    layerBtns.find((x) => x.key === key)?.el.setAttribute('aria-pressed', String(on));
  };

  /** Picking a tone also mutes the sea, and colour-mapping it leaves the last tone remembered. */
  const setSea = (id: 'mapped' | SeaTone) => {
    globe.ocean = id === 'mapped';
    if (id !== 'mapped') globe.seaTone = id;
    for (const b of seaSeg.btns) b.el.setAttribute('aria-pressed', String(b.id === id));
    layoutSeg(seaSeg.root);
  };

  /** `fromSlider`, as with speed: the input already holds the value, so don't write it back. */
  const setStars = (amount: number, fromSlider = false) => {
    globe.starAmount = amount;
    const n = starCount(amount);
    starsBig.textContent = n === 0 ? 'none' : n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`;
    if (!fromSlider) starsInput.value = String(Math.round(amount * STAR_STEPS));
  };

  const setAlike = (on: boolean) => {
    globe.alike = on && globe.place !== null;
    say(() => (globe.alike ? pinned.info.querySelector('.place__note')!.textContent! : 'The whole map is lit again.'));
  };

  /** How tall the timeline is without a place in it, which is what the globe was framed for. */
  let bareHeight = 0;
  /**
   * Slides the globe up to make room for the taller timeline: well clear of it where there is sky to
   * spare, as on a phone, and as far as the top of the window where the globe fills the screen.
   */
  const layoutStage = () => {
    const focused = root.classList.contains('focused');
    const { offsetHeight: tall } = transport;
    if (!globe.place) bareHeight = tall;
    root.style.setProperty('--timeline', `${tall}px`);
    const grown = globe.place && !focused ? Math.max(tall - bareHeight, 0) : 0;
    const sky = root.clientHeight / 2 - (Math.min(root.clientWidth, root.clientHeight) * 0.92) / 2;
    globe.lift = Math.round(Math.min(grown * 0.75, Math.max(sky - header.offsetHeight - 24, Math.min(sky, grown / 2), 0)));
  };

  const setPlace = (place: Place | null, announce = true) => {
    const had = globe.place !== null;
    globe.place = place;
    if (!place) globe.alike = false;
    root.classList.toggle('pinned', place !== null);
    if (place && !pinned.info.isConnected) transport.prepend(pinned.info, pinned.curve);
    if (!place && had) {
      // Taking the focused button away would drop the keyboard back at the top of the page.
      if (pinned.info.contains(document.activeElement)) play.focus();
      pinned.info.remove();
      pinned.curve.remove();
    }
    pinned.update();
    layoutStage();
    scrub.setAttribute('aria-valuetext', spokenDate());
    if (announce) say(() => (place ? pinned.describe() : 'Unpinned.'), 300);
    // The timeline may just have grown over the very point that was picked.
    const spot = place && globe.locate(place);
    if (place && (!spot || spot.y - globe.lift > transport.offsetTop - 28)) globe.goTo(place);
  };

  globe.onPick(({ lon, lat }) => {
    // A click that closes the settings is not also a click on the globe behind them.
    if (settings.dataset.open === 'true') return;
    // To a hundredth of a degree, about a kilometre: what a link carries, so both say the same.
    const [x, y] = [lon, lat].map((n) => Math.round(n * 100) / 100) as [number, number];
    setPlace({ lon: x, lat: y });
    // The legend has just marked where on the scale this place is.
    reveal();
  });

  let hideTimer: number;
  const scheduleHide = (delay = IDLE_MS) => {
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (settings.dataset.open === 'true' || root.classList.contains('focused')) return;
      if (root.querySelector(':focus-visible, .chrome :active, .chrome:active')) return;
      if (matchMedia('(hover: hover)').matches && root.querySelector('.chrome:hover, .focus-btn:hover')) {
        return;
      }
      root.classList.add('idle');
    }, delay);
  };
  const reveal = () => {
    root.classList.remove('idle');
    scheduleHide();
  };
  scheduleHide(INTRO_MS);

  const setSettingsOpen = (open: boolean) => {
    settings.dataset.open = String(open);
    btnGear.setAttribute('aria-expanded', String(open));
  };

  const setFocusMode = (on: boolean) => {
    root.classList.toggle('focused', on);
    focus.setAttribute('aria-pressed', String(on));
    focus.innerHTML = icon(on ? collapse : expand);
    focus.title = on ? 'Show controls (Esc)' : 'Focus mode';
    globe.readPin = on;
    layoutStage();
  };
  focus.addEventListener('click', () => setFocusMode(!root.classList.contains('focused')));
  prev.addEventListener('click', () => seek(globe.month - 1));
  next.addEventListener('click', () => seek(globe.month + 1));
  play.addEventListener('click', () => setPlaying(!playing));
  for (const b of fieldSeg.btns) {
    b.el.addEventListener('click', () => setField(b.id as 'temperature' | 'daylight'));
  }
  for (const b of modeSeg.btns) {
    b.el.addEventListener('click', () => setRelative(b.id === 'relative'));
  }
  for (const b of seaSeg.btns) {
    b.el.addEventListener('click', () => setSea(b.id as 'mapped' | SeaTone));
  }
  btnGear.addEventListener('click', (e) => {
    e.stopPropagation();
    setSettingsOpen(settings.dataset.open !== 'true');
  });
  settings.addEventListener('click', (e) => e.stopPropagation());
  // Anywhere else — including the globe — dismisses it.
  document.addEventListener('click', () => setSettingsOpen(false));

  // Grabbing the scrubber is an unambiguous request to take manual control.
  scrub.addEventListener('pointerdown', () => setPlaying(false));
  scrub.addEventListener('input', () => seek(Number(scrub.value) / STEPS_PER_MONTH));
  speedInput.addEventListener('input', readSpeedSlider);
  starsInput.addEventListener('input', () => setStars(Number(starsInput.value) / STAR_STEPS, true));

  // The segmented indicators are measured from live layout, so they have to be re-measured whenever
  // that layout could have changed. Metrics-driven positioning is the price of a sliding thumb.
  let tickGap = 0;
  const layoutControls = () => {
    layoutSeg(fieldSeg.root);
    layoutSeg(modeSeg.root);
    layoutSeg(seaSeg.root);
    tickGap = ticks.offsetWidth > ticks.offsetHeight
      ? 30 / ticks.offsetWidth
      : 17 / ticks.offsetHeight;
    layoutStage();
  };
  window.addEventListener('resize', layoutControls);
  document.fonts.ready.then(layoutControls);

  window.addEventListener('keydown', (e) => {
    // Browser and OS chords (Ctrl+R reload, Cmd+D bookmark, Alt+←) are not ours to answer.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    reveal();
    // Escape closes the settings and focus mode even when focus is in a slider.
    if (e.key === 'Escape') {
      const open = settings.dataset.open === 'true';
      if (open) btnGear.focus();
      // One thing at a time, the one on top first.
      if (!open && !root.classList.contains('focused')) setPlace(null);
      setSettingsOpen(false);
      setFocusMode(false);
      return;
    }
    // Typing into a field is not a shortcut either (Space keeps working over the range sliders).
    const t = e.target;
    if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
    if (t instanceof HTMLElement && t.isContentEditable) return;
    if (t instanceof HTMLInputElement && e.key !== ' ') return;
    if (e.key === ' ') {
      if (e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible')) return;
      e.preventDefault();
      setPlaying(!playing);
    } else if (e.key === 'r' || e.key === 'R') {
      setRelative(!globe.relative);
    } else if (e.key === 'l' || e.key === 'L') {
      setLayer('labels', !globe.labels);
    } else if (e.key === 'b' || e.key === 'B') {
      setLayer('borders', !globe.borders);
    } else if (e.key === 'o' || e.key === 'O') {
      // Still an on/off key: "off" is whichever flat tone was picked last.
      setSea(globe.ocean ? globe.seaTone : 'mapped');
    } else if (RELIEF_3D_ENABLED && (e.key === 'h' || e.key === 'H')) {
      setLayer('height', !globe.height);
    } else if (e.key === 'd' || e.key === 'D') {
      setField(globe.field === 'daylight' ? 'temperature' : 'daylight');
    } else if (e.key === 's' || e.key === 'S') {
      if (globe.place) setAlike(!globe.alike);
    } else if (e.key === '+' || e.key === '=') {
      globe.zoom('in');
    } else if (e.key === '-') {
      globe.zoom('out');
    } else if (e.key === '[') {
      nudgeSpeed(-5);
    } else if (e.key === ']') {
      nudgeSpeed(5);
    } else if (e.key === 'ArrowRight') {
      seek(globe.month + (e.shiftKey ? 1 : 0.25));
    } else if (e.key === 'ArrowLeft') {
      seek(globe.month - (e.shiftKey ? 1 : 0.25));
    }
  });

  // Pointer position is tracked here rather than in the globe so the tooltip can be placed in page
  // coordinates; the globe reports only *what* is under the cursor, not where the cursor is.
  let px = 0;
  let py = 0;
  // The hidden controls must not intercept drags. Their boxes are still measurable, so approaching
  // an edge can wake the UI without an invisible hit target over the globe.
  const panels = [header, transport, zoom, legend];
  const nearby = (panel: HTMLElement) => {
    const r = panel.getBoundingClientRect();
    return r.width > 0 &&
      px >= r.left - REVEAL_MARGIN && px <= r.right + REVEAL_MARGIN &&
      py >= r.top - REVEAL_MARGIN && py <= r.bottom + REVEAL_MARGIN;
  };
  for (const panel of panels) panel.addEventListener('pointerleave', () => scheduleHide());
  root.addEventListener('focusin', reveal);
  root.addEventListener('focusout', () => scheduleHide());
  root.addEventListener('pointerup', () => scheduleHide());
  root.addEventListener('pointercancel', () => scheduleHide());
  let tap: { x: number; y: number } | null = null;
  root.addEventListener('pointerdown', (e) => {
    tap = e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
  });
  root.addEventListener('click', (e) => {
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 8) reveal();
  }, true);
  root.addEventListener('pointermove', (e) => {
    px = e.clientX;
    py = e.clientY;
    if (e.pointerType !== 'touch' && !e.buttons && panels.some(nearby)) reveal();
  });

  /**
   * Repaints the legend from the globe's current colour window and palette.
   *
   * Both the tick text and the two gradients are rewritten only when they actually change. The
   * window moves every frame while the camera does, and blindly reassigning a thirteen-stop
   * gradient string sixty times a second would be pure waste.
   */
  const tickText: string[] = TICK_POS.map(() => '');
  let lastFromId = '';
  let lastToId = '';
  let lastZero = -1;

  const paintLegend = () => {
    const { lo, hi } = globe.window;
    const blend = globe.rampBlend;
    const { from, to } = globe.palettePair;
    const spec = globe.spec;
    const zero = zeroPosition(lo, hi, spec.pivot);

    // A diverging palette's stops are repositioned by where 0 °C falls, so the bar's white band
    // stays under freezing — which means the gradient has to be rebuilt as the window moves.
    if (from.id !== lastFromId || to.id !== lastToId || Math.abs(zero - lastZero) > 0.004) {
      barFrom.style.background = rampCss(from, zero, 'var(--direction)');
      barTo.style.background = rampCss(to, zero, 'var(--direction)');
      lastFromId = from.id;
      lastToId = to.id;
      lastZero = zero;
    }
    barTo.style.opacity = String(blend);

    // The marker only earns its place under a sequential palette. A diverging one already puts its
    // midpoint on the reference value, so a line there would just restate what the white band says.
    const dominant = blend > 0.5 ? to : from;
    const showZero = dominant.kind === 'sequential' && zero > 0.02 && zero < 0.98;
    if (zeroLabel.textContent !== spec.pivotLabel) zeroLabel.textContent = spec.pivotLabel;
    const zeroOpacity = showZero ? '1' : '0';
    zeroMark.style.opacity = zeroOpacity;
    zeroLabel.style.opacity = zeroOpacity;
    if (showZero) {
      zeroMark.style.setProperty('--pos', `${zero * 100}%`);
      zeroLabel.style.setProperty('--pos', `${zero * 100}%`);
    }

    for (let i = 0; i < TICK_POS.length; i++) {
      const next = spec.tick(lo + (hi - lo) * TICK_POS[i]!, hi - lo);
      if (next !== tickText[i]) {
        tickText[i] = next;
        tickEls[i]!.textContent = next;
      }
      // Yield to the 0 °C marker where they would print on top of each other — the marker carries
      // strictly more meaning than a rounded number a few degrees either side of it.
      tickEls[i]!.style.opacity = showZero && Math.abs(zero - TICK_POS[i]!) < tickGap ? '0' : '1';
    }
  };

  /** What the centre of the globe last read, for the keyboard, so it is only said when it changes. */
  let spoken = '';

  globe.onFrame((dt) => {
    if (playing) {
      const next = globe.month + (dt * months * speed) / YEAR_SECONDS;
      // Like a video that has caught up with its download: hold the frame, and go on when there is
      // more. The month's arrival wakes the globe, which brings us back here.
      if (globe.field === 'daylight' || field.ready(next)) setMonth(next);
      else field.want(next);
    }

    paintLegend();
    pinned.update();
    root.classList.toggle('alike', globe.alike);
    if (globe.place) {
      const { lo, hi } = globe.window;
      const value = globe.spec.id === 'daylight'
        ? sunTimes(globe.place.lat, monthToDayOfYear(globe.month, months)).daylight
        : field.sampleAt(globe.place.lon, globe.place.lat, globe.month).celsius;
      here.style.setProperty('--pos', `${Math.min(Math.max((value - lo) / (hi - lo), 0), 1) * 100}%`);
    }

    const h = globe.hover;
    if (!h) {
      tip.classList.add('hidden');
      return;
    }
    const { celsius, isLand } = field.sampleAt(h.lon, h.lat, globe.month);
    const sun = sunTimes(h.lat, monthToDayOfYear(globe.month, months));
    const spec = globe.spec;
    const daylightMode = spec.id === 'daylight';
    const ready = field.ready(globe.month);
    tip.classList.remove('hidden');

    if (document.activeElement?.matches('canvas')) {
      const landAt = (lon: number, lat: number) => field.sampleAt(lon, lat, globe.month).isLand;
      const words = `${nameAt?.(h.lon, h.lat, landAt) ?? (isLand ? 'Land' : 'Open sea')}, ${formatLonLat(h.lon, h.lat)}, ${readingAt(h)}`;
      if (words !== spoken) say(() => words);
      spoken = words;
    }

    // The headline is whichever quantity is being drawn; the other one keeps its place below, so
    // the readout answers both questions however the globe is coloured.
    const value = daylightMode ? sun.daylight : celsius;
    tipValue.textContent = ready || daylightMode ? spec.headline(value) : 'Loading';
    tipKind.textContent = spec.kind(isLand);
    tipCoords.textContent = formatLonLat(h.lon, h.lat);

    const { lo, hi } = globe.window;
    const { from, to } = globe.palettePair;
    // The swatch's whole job is to tie the number to the pixel under the cursor, so when the ocean
    // is muted it has to show the mute rather than the colour the water would otherwise have had.
    // That holds for either field: muting the sea is a cartographic choice, not a claim about what
    // is measured there, so it applies to the daylight gradient exactly as it does to temperature.
    tipSwatch.style.background =
      !isLand && !globe.ocean
        ? seaToneCss(globe.seaTone)
        : blendedCss(
            from,
            to,
            (value - lo) / (hi - lo),
            zeroPosition(lo, hi, spec.pivot),
            globe.rampBlend,
          );

    // Sun times track both the cursor's latitude and the scrubbed date, so sweeping north at a
    // fixed date and holding still while the year plays are two different, equally readable stories.
    if (sun.kind === 'normal') {
      tipRise.textContent = `↑ ${formatClock(sun.sunrise!)}`;
      tipSet.textContent = `↓ ${formatClock(sun.sunset!)}`;
    } else {
      // With no rise or set to print, the phrase carries the whole line.
      tipRise.textContent = sun.kind === 'midnight-sun' ? '↑ midnight sun' : '↓ polar night';
      tipSet.textContent = '';
    }
    // In daylight mode the duration has been promoted to the headline, so this line stops repeating
    // it and carries the temperature instead — the field the globe is no longer drawing.
    tipDaylight.textContent = daylightMode
      ? `${ready ? formatCelsius(celsius) : '…'} °C · ${isLand ? 'land' : 'ocean'}`
      : `${formatDuration(sun.daylight)} · local solar`;

    // Keep the card inside the viewport, flipping side and lifting it clear of the pointer.
    const w = tip.offsetWidth;
    const hgt = tip.offsetHeight;
    const { x: hx, y: hy } = globe.hoverClient;
    const left = hx + 18 + w > innerWidth ? Math.max(8, hx - 18 - w) : hx + 18;
    const top = Math.min(Math.max(hy - hgt / 2, 8), innerHeight - hgt - 8);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  });

  setPlaying(false);
  setSpeed(initial.speed ?? 1);
  setField(globe.field);
  setRelative(globe.relative);
  setPalette(paletteById(globe.palette).id);
  for (const d of layerDefs) setLayer(d.key, globe[d.key]);
  setSea(globe.ocean ? 'mapped' : globe.seaTone);
  setStars(globe.starAmount);
  setMonth(globe.month);
  // Measured bare first, so the globe knows what it was framed for before a place is put back.
  const saved = globe.place;
  globe.place = null;
  layoutStage();
  if (saved) {
    const alike = globe.alike;
    setPlace(saved, false);
    globe.alike = alike;
  }
  new ResizeObserver(layoutStage).observe(transport);

  // Month names stay dim until their month is in, which is all the progress bar this needs.
  for (const mark of marks) mark.dataset.waiting = 'true';
  field.onMonth((m) => delete marks[m]!.dataset.waiting);

  return {
    get speed() {
      return speed;
    },
    get playing() {
      return playing;
    },
    get placeName() {
      return globe.place ? pinned.name : '';
    },
    setNames: (fn) => {
      nameAt = fn;
      pinned.setNames(fn);
    },
    open: ({ place, month, field: id, alike, view }) => {
      setPlaying(false);
      if (month !== undefined) setMonth(month);
      if (id) setField(id);
      setPlace(place);
      setAlike(alike ?? false);
      globe.goTo(view ?? place);
    },
  };
};
