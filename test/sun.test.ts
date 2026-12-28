import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLength, formatDuration, solarDeclination, sunTimes } from '../src/sun';

const doy = (month: number, day: number) => (Date.UTC(2026, month - 1, day) - Date.UTC(2026, 0, 0)) / 86400000;
const degrees = (day: number) => (solarDeclination(day) * 180) / Math.PI;
const near = (actual: number, expected: number, within: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual.toFixed(3)}, expected ${expected} ± ${within}`);

test('the sun turns on the days it turns in the almanac', () => {
  // 2026: solstices 21 June 08:24 and 21 December 20:50 UT.
  const days = Array.from({ length: 365 }, (_, i) => i + 1);
  assert.equal(days.reduce((a, b) => (degrees(b) > degrees(a) ? b : a)), doy(6, 21));
  assert.equal(days.reduce((a, b) => (degrees(b) < degrees(a) ? b : a)), doy(12, 21));
  near(degrees(doy(6, 21)), 23.44, 0.01, 'midsummer declination');
});

test('the sun crosses the equator when the almanac says so', () => {
  // 2026: equinoxes 20 March 14:46 and 23 September 00:05 UT; it moves 0.4 degrees a day then.
  near(degrees(doy(3, 20)), (-0.395 * (14.77 - 12)) / 24, 0.02, '20 March, noon');
  near(degrees(doy(9, 23)), (-0.39 * (12 - 0.08)) / 24, 0.02, '23 September, noon');
});

test('the longest and shortest days are as long as published', () => {
  const published: [string, number, number, number][] = [
    ['London', 51.51, 16 + 38 / 60, 7 + 50 / 60],
    ['Stockholm', 59.33, 18 + 37 / 60, 6 + 5 / 60],
    ['Reykjavik', 64.15, 21 + 8 / 60, 4 + 7 / 60],
    ['Sydney', -33.87, 9 + 54 / 60, 14 + 25 / 60],
  ];
  for (const [name, lat, june, december] of published) {
    near(dayLength(lat, solarDeclination(doy(6, 21))), june, 2 / 60, `${name} in June`);
    near(dayLength(lat, solarDeclination(doy(12, 21))), december, 2 / 60, `${name} in December`);
  }
});

test('solar noon runs ahead of and behind the clock as the equation of time does', () => {
  const noon = (day: number) => {
    const { sunrise, sunset } = sunTimes(0, day);
    return ((sunrise! + sunset!) / 2 - 12) * 60;
  };
  near(noon(doy(2, 11)), 14.2, 0.2, '11 February');
  near(noon(doy(5, 14)), -3.7, 0.2, '14 May');
  near(noon(doy(7, 26)), 6.5, 0.2, '26 July');
  near(noon(doy(11, 3)), -16.4, 0.2, '3 November');
});

test('the polar cases have no times, and are 0 and 24 hours', () => {
  assert.deepEqual(sunTimes(80, doy(6, 21)), { sunrise: null, sunset: null, daylight: 24, kind: 'midnight-sun' });
  assert.deepEqual(sunTimes(80, doy(12, 21)), { sunrise: null, sunset: null, daylight: 0, kind: 'polar-night' });
  assert.equal(sunTimes(-80, doy(12, 21)).kind, 'midnight-sun');
});

test('a duration carries its minutes over', () => {
  assert.equal(formatDuration(5 + 59.7 / 60), '6h 00m');
  assert.equal(formatDuration(24), '24h 00m');
});
