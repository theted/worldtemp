import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readRaster } from '../scripts/raster';
import { loadField, type Field, type Meta } from '../src/field';
import { formatShare, shareOfDaylight } from '../src/share';
import { extremes } from '../src/place';
import { dayLength, solarDeclination } from '../src/sun';

/**
 * The committed rasters, read by sharp and worked out the long way, against what the page says.
 */

const meta = JSON.parse(readFileSync('public/data/meta.json', 'utf8')) as Meta;
const { width: W, height: H } = meta;
const months = await Promise.all(
  Array.from({ length: 12 }, (_, m) => readRaster(`public/data/tavg_${String(m + 1).padStart(2, '0')}.webp`)),
);
const celsius = (byte: number) => meta.tMin + (byte / 255) * (meta.tMax - meta.tMin);
const texel = (m: number, x: number, y: number) => {
  const i = (Math.min(Math.max(y, 0), H - 1) * W + ((x % W) + W) % W) * 4;
  return { t: celsius(months[m]!.data[i]!), land: months[m]!.data[i + 1]! > 127 };
};

let asked: number[] = [];
let field: Field;
before(async () => {
  field = await loadField(
    meta,
    async (width, height, files) => {
      const m = Number(/tavg_(\d\d)/.exec(files[0]!.url)![1]) - 1;
      asked.push(m);
      const out = new Uint8Array(width * height * 2);
      const { data } = months[m]!;
      for (let i = 0; i < width * height; i++) {
        out[i * 2] = data[i * 4]!;
        out[i * 2 + 1] = data[i * 4 + 1]!;
      }
      return out;
    },
    11.4,
    '/',
  );
});

test('only the two months around the date are waited for, and the rest follow outward', async () => {
  assert.deepEqual(asked.slice(0, 2), [11, 0]);
  assert.equal(field.ready(11.4), true);
  await new Promise((ok) => setTimeout(ok, 200));
  assert.deepEqual(asked, [11, 0, 1, 10, 2, 9, 3, 8, 4, 7, 5, 6]);
  assert.ok(field.yearAt(0, 0).every((t) => t !== null));
});

test('a reading is the four cells around the point and the two months around the date', () => {
  for (let i = 0; i < 400; i++) {
    const [lon, lat, month] = [Math.random() * 360 - 180, Math.random() * 178 - 89, Math.random() * 12];
    const [cx, cy] = [(lon + 180) * 6 - 0.5, (90 - lat) * 6 - 0.5];
    const [x, y] = [Math.floor(cx), Math.floor(cy)];
    const m0 = Math.floor(month) % 12;
    const at = (m: number) =>
      texel(m, x, y).t * (x + 1 - cx) * (y + 1 - cy) +
      texel(m, x + 1, y).t * (cx - x) * (y + 1 - cy) +
      texel(m, x, y + 1).t * (x + 1 - cx) * (cy - y) +
      texel(m, x + 1, y + 1).t * (cx - x) * (cy - y);
    const expected = at(m0) * (1 - (month % 1)) + at((m0 + 1) % 12) * (month % 1);
    assert.ok(Math.abs(field.sampleAt(lon, lat, month).celsius - expected) < 1e-6, `${lat}, ${lon}, ${month}`);
    assert.ok(Math.abs(field.yearAt(lon, lat)[m0]! - at(m0)) < 1e-6);
  }
});

test('the coldest and warmest months are the ones the weather services publish', () => {
  // Station normals, 1991-2020, coldest and warmest month. A ten-minute cell and a later decade
  // move a mean by a degree or two, never the season.
  const normals: [string, number, number, string[], number, string[], number][] = [
    ['Stockholm', 59.35, 18.05, ['Jan', 'Feb'], -1, ['Jul'], 18.7],
    ['Yakutsk', 62.02, 129.72, ['Jan'], -37, ['Jul'], 20],
    ['Phoenix', 33.43, -112.02, ['Dec', 'Jan'], 13, ['Jul'], 35],
    ['Sydney', -33.86, 151.1, ['Jul'], 13, ['Jan', 'Feb'], 23.5],
    ['Delhi', 28.6, 77.2, ['Jan'], 13.9, ['Jun', 'May'], 33.3],
    ['Winnipeg', 49.9, -97.24, ['Jan'], -16.4, ['Jul'], 19.7],
  ];
  for (const [name, lat, lon, cold, low, warm, high] of normals) {
    const range = extremes(field.yearAt(lon, lat))!;
    assert.ok(cold.includes(meta.monthLabels[range.low.at]!), `${name} coldest in ${meta.monthLabels[range.low.at]}`);
    assert.ok(warm.includes(meta.monthLabels[range.high.at]!), `${name} warmest in ${meta.monthLabels[range.high.at]}`);
    assert.ok(Math.abs(range.low.value - low) < 3, `${name}: ${range.low.value} against ${low}`);
    assert.ok(Math.abs(range.high.value - high) < 3, `${name}: ${range.high.value} against ${high}`);
  }
});

test('the share of the land or the sea that is alike, against every cell of the raster', () => {
  const cases: [string, number, number, number][] = [
    ['Stockholm, late December', 59.33, 18.07, 11.4],
    ['Sahara, July', 23, 10, 6],
    ['equatorial Pacific, April', 0, -140, 3],
  ];
  for (const [name, lat, lon, month] of cases) {
    const here = field.sampleAt(lon, lat, month);
    const [m0, f] = [Math.floor(month), month % 1];
    let near = 0;
    let all = 0;
    for (let y = 0; y < H; y++) {
      const area = Math.cos(((90 - (y + 0.5) / 6) * Math.PI) / 180);
      for (let x = 0; x < W; x++) {
        const a = texel(m0, x, y);
        if (a.land !== here.isLand) continue;
        all += area;
        const t = a.t * (1 - f) + texel((m0 + 1) % 12, x, y).t * f;
        if (Math.abs(t - here.celsius) <= 1) near += area;
      }
    }
    const share = field.shareNear(here.celsius, 1, here.isLand, month);
    assert.ok(Math.abs(share - near / all) < 0.002, `${name}: ${share} against ${near / all}`);
    assert.ok(share > 0, name);
  }
});

test('the share of the Earth with a day this long, against the area of the band it makes', () => {
  // Midsummer: the band is one belt of latitude, and a belt's area is the difference of two sines.
  const day = 172;
  const hours = dayLength(50, solarDeclination(day));
  const edge = (target: number) => {
    let [lo, hi] = [0, 66];
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (dayLength(mid, solarDeclination(day)) < target) lo = mid;
      else hi = mid;
    }
    return Math.sin((lo * Math.PI) / 180);
  };
  const belt = (edge(hours + 0.25) - edge(hours - 0.25)) / 2;
  assert.ok(Math.abs(shareOfDaylight(hours, day) - belt) < 0.003);
  // At the equinox it is the same twelve hours nearly everywhere.
  assert.ok(shareOfDaylight(dayLength(0, solarDeclination(80)), 80) > 0.9);
});

test('shares are said the way a person would', () => {
  assert.equal(formatShare(0.0213), '2.1 %');
  assert.equal(formatShare(0.42), '42 %');
  assert.equal(formatShare(0.0004), 'Under 0.1 %');
  assert.equal(formatShare(1), 'All');
});
