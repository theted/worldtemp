import type { Field } from './field';
import { formatCelsius, type FieldSpec } from './fields';
import type { Globe } from './globe';
import type { NameAt } from './countries';
import { formatLonLat } from './geo';
import { blendedCss, zeroPosition } from './ramp';
import { dayToDateLabel, monthToDateLabel, monthToDayOfYear } from './calendar';
import { formatShare, shareOfDaylight } from './share';
import { formatClock, formatDuration, sunTimes } from './sun';
import {
  ALIKE_CELSIUS,
  ALIKE_HOURS,
  daylightYear,
  extremes,
  lightOn,
  lightSentence,
  type Place,
} from './place';
import { createYear, type YearAxis } from './year';

/**
 * The pinned place: its name, its reading for the date on the scrubber, and its year.
 *
 * It lives inside the timeline rather than in a card of its own, because the scrubber is already
 * the axis its curve needs. So the timeline grows upward when a place is pinned, and shrinks back
 * when it is let go.
 */

export interface Pinned {
  /** The text half and the curve half; the timeline's grid places them. */
  info: HTMLElement;
  curve: HTMLElement;
  /** Brings the text and the curve up to date. Cheap to call every frame: it repaints on change. */
  update(): void;
  setNames(nameAt: NameAt): void;
  /** What the place is called, once the borders are in. */
  readonly name: string;
  /** The whole story in words, for a screen reader. */
  describe(): string;
}

export const createPinned = (
  globe: Globe,
  field: Field,
  axis: YearAxis,
  on: { seek(month: number): void; close(): void; link(): Promise<boolean>; alike(on: boolean): void },
  iconButton: (label: string, paths: string) => HTMLButtonElement,
): Pinned => {
  const { months, monthLabels } = field.meta;
  const date = (day: number) => dayToDateLabel(day, monthLabels);

  const info = document.createElement('section');
  info.className = 'place';
  info.setAttribute('aria-label', 'Pinned place');
  info.innerHTML = `
    <div class="place__head">
      <button type="button" class="place__name" title="Turn the globe to this place"></button>
    </div>
    <p class="place__at"></p>
    <p class="place__now"><span class="swatch"></span><strong></strong></p>
    <button type="button" class="chip place__alike" aria-pressed="false"></button>
    <p class="place__note"></p>`;
  const find = <T extends HTMLElement>(selector: string) => info.querySelector<T>(selector)!;
  const nameEl = find<HTMLButtonElement>('.place__name');
  const atEl = find('.place__at');
  const swatch = find('.swatch');
  const valueEl = find('strong');
  const alike = find<HTMLButtonElement>('.place__alike');
  const note = find('.place__note');

  const LINK = '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7"/><path d="M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17"/>';
  const link = iconButton('Copy a link to this view', LINK);
  const close = iconButton('Unpin', '<path d="m6 6 12 12M18 6 6 18"/>');
  close.title = 'Unpin (Esc)';
  find('.place__head').append(link, close);

  const year = createYear(axis, on.seek);
  const picture = year.root.querySelector('svg')!;

  nameEl.addEventListener('click', () => globe.place && globe.goTo(globe.place));
  close.addEventListener('click', on.close);
  alike.addEventListener('click', () => on.alike(!globe.alike));

  let nameAt: NameAt | null = null;
  let name = '';
  let hours: number[] = [];
  let place: Place | null = null;
  let drawnFor = '';
  let shareFor = '';
  let share = 0;
  /** While set, the note says this instead. */
  let said: string | null = null;

  link.addEventListener('click', async () => {
    said = (await on.link()) ? 'Link copied. It opens on this place, date and view.' : 'Copy the address of this page: it is the link.';
    globe.wake();
    setTimeout(() => {
      said = null;
      globe.wake();
    }, 3500);
  });

  const settle = (p: Place) => {
    place = p;
    hours = daylightYear(p.lat);
    const { isLand } = field.sampleAt(p.lon, p.lat, globe.month);
    const landAt = (lon: number, lat: number) => field.sampleAt(lon, lat, globe.month).isLand;
    name = nameAt?.(p.lon, p.lat, landAt) ?? (nameAt ? (isLand ? 'A small island' : 'Open sea') : '');
    // Before the borders are in there is no name to give, and coordinates are never wrong.
    nameEl.textContent = name || formatLonLat(p.lon, p.lat);
    atEl.textContent = `${formatLonLat(p.lon, p.lat)}, ${isLand ? 'air temperature' : 'sea temperature'}`;
    drawnFor = shareFor = '';
  };

  const text = (node: HTMLElement, value: string) => {
    if (node.textContent !== value) node.textContent = value;
  };

  const reading = (p: Place) => {
    const sun = sunTimes(p.lat, monthToDayOfYear(globe.month, months));
    const { celsius, isLand } = field.sampleAt(p.lon, p.lat, globe.month);
    const daylight = globe.spec.id === 'daylight';
    const ready = daylight || field.ready(globe.month);
    return { sun, celsius, isLand, daylight, ready, value: daylight ? sun.daylight : celsius };
  };

  const colourOf = (spec: FieldSpec) => {
    const { lo, hi } = globe.window;
    const { from, to } = globe.palettePair;
    const zero = zeroPosition(lo, hi, spec.pivot);
    return (value: number) => blendedCss(from, to, (value - lo) / (hi - lo), zero, globe.rampBlend);
  };

  const sunLine = ({ sun }: ReturnType<typeof reading>, day: number) => {
    const turn = lightSentence(lightOn(hours, day), date);
    return sun.kind === 'normal'
      ? `Sun ${formatClock(sun.sunrise!)} to ${formatClock(sun.sunset!)}, solar time. ${turn}.`
      : `${turn}.`;
  };

  const update = () => {
    const p = globe.place;
    if (!p) {
      place = null;
      return;
    }
    if (p !== place) settle(p);
    const now = reading(p);
    const spec = globe.spec;
    const day = monthToDayOfYear(globe.month, months);
    const colour = colourOf(spec);

    text(valueEl, now.ready ? spec.headline(now.value) : 'Loading');
    swatch.style.background = now.ready ? colour(now.value) : 'transparent';
    text(alike, now.daylight ? 'Same daylight' : 'Same temperature');
    alike.setAttribute('aria-pressed', String(globe.alike));
    alike.title = `Light up everywhere like this${now.daylight ? '' : ', land with land and sea with sea'} (S)`;

    if (said) text(note, said);
    else if (globe.alike && now.ready) {
      const key = `${day}|${now.daylight}|${field.ready(globe.month)}`;
      if (key !== shareFor) {
        shareFor = key;
        share = now.daylight
          ? shareOfDaylight(now.value, day)
          : field.shareNear(now.celsius, ALIKE_CELSIUS, now.isLand, globe.month);
      }
      text(
        note,
        now.daylight
          ? `${formatShare(share)} of the Earth has a day this long, within ${ALIKE_HOURS * 60} minutes.`
          : `${formatShare(share)} of the world’s ${now.isLand ? 'land' : 'sea'} is within ${ALIKE_CELSIUS} °C of this.`,
      );
    } else text(note, sunLine(now, day));

    // The curve itself changes with the place, the field, the months in, and the legend's window.
    const temps = field.yearAt(p.lon, p.lat);
    const { lo, hi } = globe.window;
    const { from, to } = globe.palettePair;
    const key = [spec.id, temps.filter((t) => t !== null).length, lo.toFixed(1), hi.toFixed(1), from.id, to.id, globe.rampBlend.toFixed(2)].join('|');
    if (key !== drawnFor) {
      drawnFor = key;
      year.draw({ place: p, daylight: now.daylight, temps, colour });
      picture.setAttribute('aria-label', picturePlainly(temps, now.daylight));
    }
    year.mark(globe.month, now.ready ? now.value : null);
  };

  /** The picture in words: every month of it, since there is nowhere else to read them all. */
  const picturePlainly = (temps: readonly (number | null)[], daylight: boolean) => {
    const list = monthLabels.map((label, m) => {
      const t = daylight ? hours[monthToDayOfYear(m, months) - 1]! : temps[m];
      return `${label} ${t === null || t === undefined ? 'loading' : daylight ? formatDuration(t) : `${formatCelsius(t)}°`}`;
    });
    return `${daylight ? 'Hours of daylight' : 'Average temperature'} through the year: ${list.join(', ')}.`;
  };

  const describe = () => {
    const p = globe.place;
    if (!p) return '';
    const now = reading(p);
    const when = monthToDateLabel(globe.month, months, monthLabels);
    const range = extremes(field.yearAt(p.lon, p.lat));
    const parts = [
      `${name || 'Pinned'}, ${formatLonLat(p.lon, p.lat)}.`,
      now.ready ? `${globe.spec.headline(now.value)} on ${when}.` : '',
      range && !now.daylight
        ? `Coldest in ${monthLabels[range.low.at]}, ${formatCelsius(range.low.value)} °C. Warmest in ${monthLabels[range.high.at]}, ${formatCelsius(range.high.value)} °C.`
        : '',
      sunLine(now, monthToDayOfYear(globe.month, months)),
    ];
    return parts.filter(Boolean).join(' ');
  };

  return {
    info,
    curve: year.root,
    update,
    setNames: (fn) => {
      nameAt = fn;
      place = null;
      globe.wake();
    },
    get name() {
      return name;
    },
    describe,
  };
};
