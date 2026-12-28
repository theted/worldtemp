import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { readRaster } from '../scripts/raster';
import { createNameAt } from '../src/countries';
import { UNLISTED } from '../src/unlisted';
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
  assert.equal(say(0, 3, 1), 'About 12 hours of light, all year');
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

test('the extremes of a year: the middle of a level stretch, and nothing while a month is missing', () => {
  assert.deepEqual(extremes([3, 1, 1, 1, 7]), { low: { at: 2, value: 1 }, high: { at: 4, value: 7 } });
  // Level across the turn of the year.
  assert.deepEqual(extremes([0, 5, 9, 9, 0, 0], 1), { low: { at: 6, value: 0 }, high: { at: 3, value: 9 } });
  assert.deepEqual(extremes([2, 2, 2]), { low: { at: 1, value: 2 }, high: { at: 1, value: 2 } });
  assert.equal(extremes([3, null, 1]), null);
  // So the polar night and the midnight sun are centred on the solstices, at both ends of the Earth.
  for (const lat of [69.65, 78.2, 89]) {
    const north = extremes(daylightYear(lat), 1)!;
    const south = extremes(daylightYear(-lat), 1)!;
    for (const day of [north.high.at, south.low.at]) assert.ok(Math.abs(day - doy(6, 21)) <= 2, `${lat}: ${day}`);
    for (const day of [north.low.at, south.high.at]) assert.ok(Math.abs(day - doy(12, 21)) <= 2, `${lat}: ${day}`);
  }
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

const january = await readRaster('public/data/tavg_01.webp');
const landAt = (lon: number, lat: number) => {
  const x = Math.min(Math.floor((lon + 180) * 6), january.width - 1);
  const y = Math.min(Math.floor((90 - lat) * 6), january.height - 1);
  return january.data[(y * january.width + x) * 4 + 1]! > 127;
};

test('places on land are in the right country', () => {
  const places: [string, number, number][] = [
    ['Sweden', 59.33, 18.07], ['Norway', 59.91, 10.75], ['Denmark', 55.68, 12.57], ['Finland', 60.17, 24.94],
    ['Portugal', 38.72, -9.14], ['Iceland', 64.15, -21.9], ['Greece', 37.98, 23.73], ['United Kingdom', 51.51, -0.13],
    ['United States', 40.71, -74.01], ['United States', 21.4, -157.95], ['United States', 61.22, -149.8], ['Canada', 45.42, -75.7],
    ['Brazil', -22.85, -43.3], ['Argentina', -34.65, -58.5], ['Chile', -33.45, -70.67], ['South Africa', -26.2, 28.05],
    ['Lesotho', -29.6, 28.2], ['DR Congo', -4.35, 15.35], ['Egypt', 30.04, 31.24], ['Madagascar', -18.88, 47.51],
    ['India', 28.61, 77.21], ['Japan', 35.7, 139.6], ['Australia', -33.87, 151.1], ['New Zealand', -36.95, 174.8],
    ['Russia', 62.03, 129.73], ['Russia', 66.2, -172], ['Fiji', -17.8, 178], ['Bosnia and Herzegovina', 43.86, 18.41],
    ['Russia', 69.2, 90], ['Russia', 69.2, 175], ['Russia', 67, -175], ['Caspian Sea', 42, 50.5], ['Azerbaijan', 40.4, 49.7], ['Antarctica', -89.5, 0], ['Antarctica', -78.2, 165], ['Greenland', 72, -40], ['Sweden', 55.6, 13.1],
  ];
  for (const [country, lat, lon] of places) assert.equal(nameAt(lon, lat, landAt), country, `${lat}, ${lon}`);
});

test('an island is not handed to whoever is nearest', () => {
  const islands: [string, number, number][] = [
    ['Malta', 35.9, 14.4], ['Bahrain', 26.05, 50.55], ['Singapore', 1.35, 103.82], ['Greece', 39.2, 26.2],
    ['Greece', 36.2, 28], ['Greece', 38.4, 26.05], ['Greece', 36.8, 27.1], ['Denmark', 55.12, 14.92],
    ['Tsushima, Japan', 34.4, 129.33], ['Canary Islands, Spain', 28.4, -14], ['Mauritius', -20.3, 57.55],
    ['Andorra', 42.55, 1.58], ['Liechtenstein', 47.16, 9.55], ['Barbados', 13.17, -59.55],
    ['Malaysia', 1.6, 103.6], ['Turkey', 39.1, 27.0], ['Turkey', 36.85, 28.3], ['Austria', 47.25, 9.75], ['Saudi Arabia', 26.3, 49.9],
    ['Island near Morocco', 30, -10.5],
  ];
  const only = (lon: number, lat: number) => (lat === 30 ? lon === -10.5 : landAt(lon, lat)); // one lone cell, made up
  for (const [name, lat, lon] of islands) assert.equal(nameAt(lon, lat, only), name, `${lat}, ${lon}`);
});

test('every name in the table of missing islands is reached by some land', () => {
  const unreached: string[] = [];
  for (const [name, lat, lon, radius] of UNLISTED.filter(([, , , r]) => r > 0.1)) {
    let found = false;
    for (let y = lat - radius; y <= lat + radius && !found; y += 1 / 12) {
      for (let x = lon - radius; x <= lon + radius && !found; x += 1 / 12) found = landAt(x, y) && nameAt(x, y, landAt) === name;
    }
    if (!found) unreached.push(name);
  }
  assert.deepEqual(unreached, []);
});

test('the sea is named after the nearest coast, until there is none', () => {
  const sea = () => false;
  assert.equal(nameAt(1.5, 43, sea), 'Sea off France'); // where the coarse outline says land
  assert.equal(nameAt(3, 56, sea), 'Sea off United Kingdom'); // 310 km out
  assert.equal(nameAt(-20, 50, sea), null);
  assert.equal(nameAt(-140, 0, sea), null);
  assert.equal(nameAt(19, 57.7, sea), 'Sea off Sweden');
});
