import { dateToMonth, monthToDayOfYear } from './calendar';
import { dayLength, solarDeclination } from './sun';

/**
 * What a pinned place has to say for itself: its year, and when the light turns.
 *
 * Plain numbers in, plain numbers out, with no DOM and no WebGL, so `npm test` can check every one
 * of these against values worked out another way.
 */

export interface Place {
  lon: number;
  lat: number;
}

/** "Like here" means within this many degrees Celsius, or this many hours of daylight. */
export const ALIKE_CELSIUS = 1;
export const ALIKE_HOURS = 0.25;

const DAYS = 365;

/** Hours of daylight for every day of the year at a latitude; index 0 is 1 January. */
export const daylightYear = (lat: number): number[] =>
  Array.from({ length: DAYS }, (_, i) => dayLength(lat, solarDeclination(i + 1)));

export interface Extreme {
  /** Index of the month, or day of the year from 1, depending on which list it came from. */
  at: number;
  value: number;
}

/**
 * The lowest and highest value of a year, or null while any of it is missing.
 *
 * Where a value holds for several days running, the extreme is the middle of them, counting round
 * the turn of the year: the polar night has no shortest day, and its midpoint is the solstice.
 */
export const extremes = (
  values: readonly (number | null)[],
  first = 0,
): { low: Extreme; high: Extreme } | null => {
  const n = values.length;
  const known = values.filter((v) => v !== null);
  if (n === 0 || known.length < n) return null;
  const middleOf = (value: number): Extreme => {
    let start = known.indexOf(value);
    if (start === 0) while (start > -n && known[(start - 1 + n) % n] === value) start--;
    let end = start;
    while (end - start < n - 1 && known[(end + 1 + n) % n] === value) end++;
    return { at: ((Math.floor((start + end) / 2) + n) % n) + first, value };
  };
  return { low: middleOf(Math.min(...known)), high: middleOf(Math.max(...known)) };
};

/** Under this much difference between the longest and shortest day, there is no turn worth naming. */
export const STEADY_HOURS = 1 / 6;

export type Light =
  | { kind: 'steady' }
  /** `until` is the first day it stops being true, as a day of the year. */
  | { kind: 'longer' | 'shorter' | 'sun-up' | 'sun-down'; until: number };

/**
 * What the light is doing on a given day, and the day that changes.
 *
 * Read off the list of day lengths rather than off the solstice dates, because the list also knows
 * the places where the turn is somewhere else: inside the polar circles the days stop growing when
 * the sun stops setting, weeks before midsummer.
 */
export const lightOn = (year: readonly number[], dayOfYear: number): Light => {
  const at = (day: number) => year[(((day - 1) % DAYS) + DAYS) % DAYS]!;
  const wrap = (day: number) => (((day - 1) % DAYS) + DAYS) % DAYS + 1;
  const range = extremes(year)!;
  if (range.high.value - range.low.value < STEADY_HOURS) return { kind: 'steady' };

  const now = at(dayOfYear);
  const next = at(dayOfYear + 1);
  const kind = now >= 24 && next >= 24 ? 'sun-up' : now <= 0 && next <= 0 ? 'sun-down' : next > now ? 'longer' : 'shorter';
  const holds = {
    'sun-up': (d: number) => at(d) >= 24,
    'sun-down': (d: number) => at(d) <= 0,
    longer: (d: number) => at(d + 1) > at(d),
    shorter: (d: number) => at(d + 1) < at(d),
  }[kind];
  let day = dayOfYear;
  while (day < dayOfYear + DAYS && holds(day)) day++;
  return { kind, until: wrap(day) };
};

/** `lightOn` as a sentence. `date` prints a day of the year the way the timeline does. */
export const lightSentence = (light: Light, date: (dayOfYear: number) => string): string => {
  switch (light.kind) {
    case 'steady':
      return 'About 12 hours of light, all year';
    case 'sun-up':
      return `The sun stays up until ${date(light.until)}`;
    case 'sun-down':
      return `The sun stays down until ${date(light.until)}`;
    default:
      return `Days get ${light.kind} until ${date(light.until)}`;
  }
};

/** Where a day of the year sits on the month axis. */
export const dayToMonth = (dayOfYear: number, months: number): number =>
  dateToMonth(new Date(Date.UTC(2001, 0, dayOfYear)), months);

// -------------------------------------------------------------------------------------------------
// the link
// -------------------------------------------------------------------------------------------------

/** Where the globe is looking from. `zoom` is 1 where the whole globe just fits, whatever the screen. */
export interface View extends Place {
  zoom: number;
}

/** Everything a shared link brings back. Parts that are missing or make no sense are left out. */
export interface Shared {
  place: Place;
  month?: number;
  field?: 'temperature' | 'daylight';
  alike?: boolean;
  view?: View;
}

const numbers = (text: string | null, count: number): number[] | null => {
  if (!text) return null;
  const parts = text.split(',');
  if (parts.length !== count || !parts.every((p) => /^-?\d{1,3}(\.\d{1,6})?$/.test(p))) return null;
  return parts.map(Number);
};

const toPlace = (n: number[] | null): Place | undefined =>
  n && Math.abs(n[0]!) <= 90 && Math.abs(n[1]!) <= 180 ? { lat: n[0]!, lon: n[1]! } : undefined;

/**
 * Reads a link's hash, `#place=59.33,18.07&date=12-28&show=daylight&alike=1&view=45.00,15.00,1.00`.
 *
 * Latitude first, the way coordinates are written everywhere people copy them from. It is a hash
 * and not a query so that it never reaches the server or splits the CDN's cache.
 */
export const readLink = (hash: string, months: number): Shared | null => {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const place = toPlace(numbers(q.get('place'), 2));
  if (!place) return null;

  const shared: Shared = { place };
  const date = /^(\d{2})-(\d{2})$/.exec(q.get('date') ?? '');
  if (date) {
    const [m, d] = [Number(date[1]), Number(date[2])];
    const day = new Date(Date.UTC(2001, m - 1, d));
    // 2001 has no 29 February, and Date rolls nonsense like 02-31 over into March.
    if (day.getUTCMonth() === m - 1 && day.getUTCDate() === d) shared.month = dateToMonth(day, months);
  }
  const show = q.get('show');
  if (show === 'daylight' || show === 'temperature') shared.field = show;
  shared.alike = q.get('alike') === '1';
  const v = numbers(q.get('view'), 3);
  const from = v && toPlace(v.slice(0, 2));
  if (from && v[2]! > 0) shared.view = { ...from, zoom: Math.min(Math.max(v[2]!, 0.4), 12) };
  return shared;
};

/** The hash for the current view, the exact reverse of `readLink`. */
export const writeLink = (s: Required<Shared>, months: number): string => {
  const day = new Date(Date.UTC(2001, 0, monthToDayOfYear(s.month, months)));
  const two = (n: number) => String(n).padStart(2, '0');
  const pair = (p: Place) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;
  return [
    `#place=${pair(s.place)}`,
    `date=${two(day.getUTCMonth() + 1)}-${two(day.getUTCDate())}`,
    `show=${s.field}`,
    ...(s.alike ? ['alike=1'] : []),
    `view=${pair(s.view)},${s.view.zoom.toFixed(2)}`,
  ].join('&');
};
