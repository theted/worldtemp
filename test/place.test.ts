import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { createNameAt } from '../src/countries';
import { dateToMonth, dayToDateLabel, monthToDayOfYear } from '../src/calendar';
import {
  daylightYear,
  dayToMonth,
  extremes,
  lightOn,
  lightSentence,
  readLink,
  writeLink,
  type Shared,
} from '../src/place';

const LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const doy = (month: number, day: number) => (Date.UTC(2026, month - 1, day) - Date.UTC(2026, 0, 0)) / 86400000;
const say = (lat: number, month: number, day: number) =>
  lightSentence(lightOn(daylightYear(lat), doy(month, day)), (d) => dayToDateLabel(d, LABELS));

test('the light: which way it is going, and until when', () => {
  assert.equal(say(59.33, 12, 28), 'Days get longer until 21 Jun');
  assert.equal(say(59.33, 7, 1), 'Days get shorter until 21 Dec');
  assert.equal(say(59.33, 6, 20), 'Days get longer until 21 Jun');
  assert.equal(say(59.33, 6, 21), 'Days get shorter until 21 Dec');
  // The other way round below the equator.
  assert.equal(say(-33.87, 12, 28), 'Days get shorter until 21 Jun');
  assert.equal(say(0, 3, 1), '12h 07m of light, all year');
});

test('the light at Tromsø: weeks without a sunset, weeks without a sunrise', () => {
  // The almanac for 69.65° N: midnight sun about 19 May to 25 July, polar night 27 November to 15 January.
  const until = (month: number, day: number) => lightOn(daylightYear(69.65), doy(month, day));
  const within = (light: ReturnType<typeof until>, kind: string, month: number, day: number) => {
    assert.equal(light.kind, kind);
    assert.ok('until' in light && Math.abs(light.until - doy(month, day)) <= 2, `${JSON.stringify(light)} against ${doy(month, day)}`);
  };
  within(until(3, 1), 'longer', 5, 19);
  within(until(6, 10), 'sun-up', 7, 26);
  within(until(9, 1), 'shorter', 11, 27);
  within(until(12, 28), 'sun-down', 1, 15);
});

test('the extremes of a year: first of a tie, and nothing at all while a month is missing', () => {
  assert.deepEqual(extremes([3, 1, 1, 7, 7]), { low: { at: 1, value: 1 }, high: { at: 3, value: 7 } });
  assert.equal(extremes([3, null, 1]), null);
});

test('a day of the year and its place on the month axis are the same day', () => {
  for (let d = 1; d <= 365; d++) assert.equal(monthToDayOfYear(dayToMonth(d, 12), 12), d);
});

test('a link brings back what it was made from', () => {
  const made: Required<Shared> = {
    place: { lat: 59.33, lon: 18.07 },
    month: dateToMonth(new Date(Date.UTC(2001, 11, 28)), 12),
    field: 'daylight',
    alike: true,
    view: { lat: -12.5, lon: -170.25, zoom: 2.5 },
  };
  const hash = writeLink(made, 12);
  assert.equal(hash, '#place=59.33,18.07&date=12-28&show=daylight&alike=1&view=-12.50,-170.25,2.50');
  const read = readLink(hash, 12)!;
  assert.equal(monthToDayOfYear(read.month!, 12), monthToDayOfYear(made.month, 12));
  assert.deepEqual({ ...read, month: 0 }, { ...made, month: 0 });
  for (let d = 1; d <= 365; d++) {
    const again = readLink(writeLink({ ...made, month: dayToMonth(d, 12) }, 12), 12)!;
    assert.equal(monthToDayOfYear(again.month!, 12), d);
  }
});

test('a link that makes no sense is no link, and a part that makes none is left out', () => {
  const junk = ['', '#', '#hello', '#place=', '#place=91,0', '#place=0,181', '#place=1', '#place=1,2,3', '#place=NaN,1', '#place=1e9,1', '#place=<b>,1', '#date=12-28'];
  for (const hash of junk) assert.equal(readLink(hash, 12), null, hash);
  const only = { place: { lat: 1, lon: 2 }, alike: false };
  for (const rest of ['', '&date=02-31', '&date=13-01', '&date=1-1', '&show=sales', '&alike=yes', '&view=1,2', '&view=1,2,0', '&view=99,2,1']) {
    assert.deepEqual(readLink(`#place=1,2${rest}`, 12), only, rest);
  }
  assert.equal(readLink('#place=1,2&view=0,0,999', 12)!.view!.zoom, 12);
});

const topo = JSON.parse(readFileSync('public/geo/countries-110m.json', 'utf8')) as Topology<{ countries: GeometryCollection }>;
const nameAt = createNameAt((feature(topo, topo.objects.countries) as unknown as { features: Parameters<typeof createNameAt>[0] }).features);

test('places on land are in the right country', () => {
  const cities: [string, number, number][] = [
    ['Sweden', 59.33, 18.07], ['Norway', 59.91, 10.75], ['Denmark', 55.68, 12.57], ['Finland', 60.17, 24.94],
    ['Portugal', 38.72, -9.14], ['Iceland', 64.15, -21.94], ['Greece', 37.98, 23.73], ['United Kingdom', 51.51, -0.13],
    ['United States', 40.71, -74.01], ['United States', 21.31, -157.86], ['United States', 61.22, -149.9], ['Canada', 45.42, -75.7],
    ['Brazil', -22.91, -43.17], ['Argentina', -34.6, -58.38], ['Chile', -33.45, -70.67], ['South Africa', -26.2, 28.05],
    ['Lesotho', -29.6, 28.2], ['DR Congo', -4.32, 15.31], ['Egypt', 30.04, 31.24], ['Madagascar', -18.88, 47.51],
    ['India', 28.61, 77.21], ['Japan', 35.68, 139.69], ['Australia', -33.87, 151.21], ['New Zealand', -36.85, 174.76],
    ['Russia', 62.03, 129.73], ['Russia', 66.2, -172], ['Fiji', -17.8, 178], ['Bosnia and Herzegovina', 43.86, 18.41],
    ['Antarctica', -89.5, 0], ['Antarctica', -77.85, 166.67], ['Greenland', 72, -40],
  ];
  for (const [country, lat, lon] of cities) assert.equal(nameAt(lon, lat, true), country, `${lat}, ${lon}`);
});

test('the sea is named after the nearest coast, until there is none', () => {
  assert.equal(nameAt(1.5, 43, false), 'Sea off France'); // the mask says sea where the coarse outline says land
  assert.equal(nameAt(3, 56, false), 'Sea off United Kingdom'); // 310 km out
  assert.equal(nameAt(-20, 50, false), null);
  assert.equal(nameAt(-140, 0, false), null);
  assert.equal(nameAt(-30, 40, false), null);
  assert.equal(nameAt(19, 57.7, false), 'Sea off Sweden');
  assert.equal(nameAt(-14.4, -7.9, true), null); // Ascension: land, and nobody's in this atlas
});
