import { dayToMonth, daylightYear, extremes, STEADY_HOURS, type Place } from './place';
import { formatDuration } from './sun';
import { formatCelsius } from './fields';
import { dayToDateLabel, monthToDayOfYear } from './calendar';

/**
 * A place's year, drawn on the scrubber's own axis.
 *
 * The slider under it is already a year from left to right, so the curve borrows that instead of
 * bringing an axis of its own: the marker on the curve stands on the slider's thumb, and dragging
 * either one moves both. The ground under the curve is filled with the legend's colours at the
 * legend's scale, so a height here and a colour on the globe are the same number twice.
 *
 * Straight lines between the twelve months, on purpose. It is what the globe shows between two
 * months too, and a curve rounded off to look nicer would disagree with the reading beside it.
 */

export interface YearChart {
  root: HTMLElement;
  /** Redraws the year of a place; months that have not arrived are gaps. */
  draw(year: YearOf): void;
  /** Moves the marker. */
  mark(month: number, value: number | null): void;
}

export interface YearOf {
  place: Place;
  daylight: boolean;
  /** The twelve monthly means, for the temperature. */
  temps: readonly (number | null)[];
  /** The colour the globe has for a value right now. */
  colour(value: number): string;
}

export interface YearAxis {
  months: number;
  labels: string[];
  /** Where a month position falls along the slider, 0–1. */
  along(month: number): number;
  /** The reverse, for a drag. */
  monthAt(along: number): number;
  /** The month positions at the slider's two ends. */
  ends: [number, number];
}

const NS = 'http://www.w3.org/2000/svg';
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};

/**
 * The least the vertical scale may span, in degrees. Singapore's year is a degree and a half from
 * end to end, and stretched to fill the box it would look like Siberia's.
 */
const MIN_SPAN = 16;

/** Room above the curve for a label, and below it for the band of light. */
const TOP = 19;
const BAND = 16;

/** From a day with no light in it to one with nothing else. */
const skyCss = (hours: number) => {
  const [night, day] = [[35, 42, 77], [255, 231, 179]];
  return `rgb(${night.map((n, i) => Math.round(n + (day[i]! - n) * (hours / 24))).join(' ')})`;
};

export const createYear = (axis: YearAxis, seek: (month: number) => void): YearChart => {
  const root = document.createElement('div');
  root.className = 'curve';
  const canvas = svg('svg', { role: 'img' });
  const defs = svg('defs');
  const ground = svg('linearGradient', { id: 'year-ground', gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0 });
  const light = svg('linearGradient', { id: 'year-light' });
  defs.append(ground, light);
  const area = svg('path', { fill: 'url(#year-ground)', class: 'curve__area' });
  const pivot = svg('line', { class: 'curve__pivot' });
  const pivotLabel = svg('text', { class: 'curve__pivot-label' });
  const line = svg('path', { class: 'curve__line' });
  const band = svg('rect', { fill: 'url(#year-light)', height: BAND, rx: 4, x: 0 });
  const turns = svg('g', { class: 'curve__turns' });
  const marks = svg('g', { class: 'curve__marks' });
  const cursor = svg('line', { class: 'curve__cursor' });
  const dot = svg('circle', { class: 'curve__dot', r: 5 });
  canvas.append(defs, area, pivot, pivotLabel, band, line, marks, cursor, turns, dot);
  root.appendChild(canvas);

  let last: YearOf | null = null;
  let at: [number, number | null] = [0, null];
  let width = 0;
  let height = 0;
  let y = (_: number) => 0;

  const mark = (month: number, value: number | null) => {
    at = [month, value];
    const x = axis.along(month) * width;
    // Down past the box, to stand on the slider's thumb.
    for (const [k, v] of Object.entries({ x1: x, x2: x, y1: value === null ? TOP : y(value), y2: height + 8 })) {
      cursor.setAttribute(k, v.toFixed(1));
    }
    dot.style.display = value === null ? 'none' : '';
    if (value !== null) {
      dot.setAttribute('cx', x.toFixed(1));
      dot.setAttribute('cy', y(value).toFixed(1));
    }
  };

  const draw = (year: YearOf) => {
    last = year;
    if (width === 0) return;
    const { place, daylight, temps, colour } = year;
    const hours = daylightYear(place.lat);
    const bottom = height - (daylight ? 0 : BAND + 4);

    // --- the points, as runs broken wherever a month is missing
    const between = (month: number) => {
      const m = ((month % axis.months) + axis.months) % axis.months;
      const [a, b] = [temps[Math.floor(m)] ?? null, temps[(Math.floor(m) + 1) % axis.months] ?? null];
      return a === null || b === null ? null : a + (b - a) * (m % 1);
    };
    const points: { x: number; value: number | null }[] = daylight
      ? hours.map((value, i) => ({ x: axis.along(dayToMonth(i + 1, axis.months)), value })).sort((a, b) => a.x - b.x)
      : [
          { x: 0, value: between(axis.ends[0]) },
          ...temps.map((value, m) => ({ x: axis.along(m), value })),
          { x: 1, value: between(axis.ends[1]) },
        ];

    // --- the scale
    const known = points.flatMap(({ value }) => (value === null ? [] : [value]));
    let [lo, hi] = daylight ? [0, 24] : [Math.min(...known), Math.max(...known)];
    const slack = daylight ? 0 : Math.max(MIN_SPAN - (hi - lo), 0) / 2;
    [lo, hi] = [lo - slack, hi + slack];
    const foot = daylight ? 1 : 12; // the coldest month still stands on a little ground
    y = (value) => TOP + ((hi - value) / (hi - lo)) * (bottom - foot - TOP);

    // --- line and ground
    let path = '';
    let fill = '';
    let run: string[] = [];
    let from = 0;
    const close = (to: number) => {
      if (run.length > 1) {
        path += `M${run.join('L')}`;
        fill += `M${from},${bottom}L${run.join('L')}L${to},${bottom}Z`;
      }
      run = [];
    };
    let previous = 0;
    for (const { x, value } of points) {
      const px = Math.round(x * width * 10) / 10;
      if (value === null) close(previous);
      else {
        if (run.length === 0) from = px;
        run.push(`${px},${y(value).toFixed(1)}`);
        previous = px;
      }
    }
    close(previous);
    line.setAttribute('d', path);
    area.setAttribute('d', fill);

    // The fill is the legend stood on end: the colour at a height is the colour of that value.
    ground.setAttribute('y1', String(TOP));
    ground.setAttribute('y2', String(bottom));
    const atHeight = (py: number) => hi - ((py - TOP) / (bottom - foot - TOP)) * (hi - lo);
    ground.replaceChildren(
      ...Array.from({ length: 13 }, (_, i) => {
        const k = i / 12;
        return svg('stop', { offset: k.toFixed(3), 'stop-color': colour(atHeight(TOP + k * (bottom - TOP))) });
      }),
    );

    // --- the reference line: freezing, or the equinox
    const reference = daylight ? 12 : 0;
    const crosses = reference > lo && reference < hi;
    for (const node of [pivot, pivotLabel]) node.style.display = crosses ? '' : 'none';
    if (crosses) {
      const py = y(reference).toFixed(1);
      for (const [k, v] of Object.entries({ x1: 0, x2: width, y1: py, y2: py })) pivot.setAttribute(k, String(v));
      pivotLabel.textContent = daylight ? '12h' : '0°';
      pivotLabel.setAttribute('x', String(width + 6));
      pivotLabel.setAttribute('y', String(Number(py) + 3.5));
    }

    // --- the band of light, from night to day, with the two days it turns written on it
    const sun = extremes(hours, 1)!;
    const turning = sun.high.value - sun.low.value > STEADY_HOURS;
    band.style.display = turns.style.display = daylight ? 'none' : '';
    turns.replaceChildren();
    if (!daylight) {
      band.setAttribute('width', String(width));
      band.setAttribute('y', String(height - BAND));
      light.replaceChildren(
        ...Array.from({ length: 37 }, (_, i) => {
          const h = hours[monthToDayOfYear(axis.monthAt(i / 36), axis.months) - 1]!;
          return svg('stop', { offset: (i / 36).toFixed(3), 'stop-color': skyCss(h) });
        }),
      );
      const notes = turning
        ? [sun.low, sun.high].map(({ at: day, value }) => ({
            text: `${dayToDateLabel(day, axis.labels)}  ${value >= 24 ? 'sun stays up' : value <= 0 ? 'sun stays down' : formatDuration(value)}`,
            x: axis.along(dayToMonth(day, axis.months)) * width,
            value,
          }))
        : [{ text: `${formatDuration(sun.low.value)} of light, all year`, x: width / 2, value: 24 }];
      for (const { text, x, value } of notes) {
        const node = svg('text', { 'text-anchor': 'middle', y: height - 4.5, class: value > 12 ? 'curve__by-day' : 'curve__by-night' });
        node.textContent = text;
        turns.append(node);
        const half = node.getComputedTextLength() / 2 + 6;
        node.setAttribute('x', Math.min(Math.max(x, half), width - half).toFixed(1));
      }
    }

    // --- the coldest and the warmest, or the shortest and the longest
    const range = daylight ? (turning ? sun : null) : extremes(temps);
    const flat = !daylight && range !== null && range.high.value - range.low.value < 1;
    marks.replaceChildren();
    if (range && !flat) {
      const spots = [range.low, range.high].map(({ at: when, value }) => {
        const month = daylight ? dayToMonth(when, axis.months) : when;
        const text = svg('text', { 'text-anchor': 'middle' });
        const name = svg('tspan', { class: 'curve__when' });
        name.textContent = `${daylight ? dayToDateLabel(when, axis.labels) : axis.labels[when]!} `;
        text.append(name, daylight ? formatDuration(value) : `${formatCelsius(value)}°`);
        marks.append(svg('circle', { cx: (axis.along(month) * width).toFixed(1), cy: y(value).toFixed(1), r: 2.5 }), text);
        return { text, x: axis.along(month) * width, y: 0, w: 0 };
      });
      // Above the highest the line gets anywhere under the label, not only at its own point.
      const above = (from: number, to: number) => {
        const under = points.flatMap(({ x, value }) => (value !== null && x * width > from - 30 && x * width < to + 30 ? [y(value)] : []));
        return Math.max(Math.min(...under) - 8, 11);
      };
      // Kept inside the box, and out of each other's way when the two months are neighbours.
      for (const s of spots) {
        s.w = s.text.getComputedTextLength();
        s.x = Math.min(Math.max(s.x, s.w / 2), width - s.w / 2);
        s.y = daylight ? above(s.x - s.w / 2, s.x + s.w / 2) : y(range[s === spots[0] ? 'low' : 'high'].value) - 8;
      }
      const [a, b] = spots as [(typeof spots)[0], (typeof spots)[0]];
      const overlap = (a.w + b.w) / 2 + 10 - Math.abs(a.x - b.x);
      if (overlap > 0 && Math.abs(a.y - b.y) < 13) {
        const [left, right] = a.x <= b.x ? [a, b] : [b, a];
        const room = Math.min(overlap / 2, left.x - left.w / 2);
        left.x -= room;
        right.x += overlap - room;
      }
      for (const s of spots) {
        s.text.setAttribute('x', s.x.toFixed(1));
        s.text.setAttribute('y', s.y.toFixed(1));
      }
    }

    mark(...at);
  };

  new ResizeObserver(() => {
    if (root.clientWidth === width && root.clientHeight === height) return;
    [width, height] = [root.clientWidth, root.clientHeight];
    canvas.setAttribute('viewBox', `0 0 ${Math.max(width, 1)} ${Math.max(height, 1)}`);
    if (last) draw(last);
  }).observe(root);

  // Dragging along the year is the same gesture as dragging the slider under it, on a bigger target.
  const drag = (e: PointerEvent) => {
    const r = root.getBoundingClientRect();
    seek(axis.monthAt(Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1)));
  };
  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    root.setPointerCapture(e.pointerId);
    drag(e);
  });
  root.addEventListener('pointermove', (e) => {
    if (root.hasPointerCapture(e.pointerId)) drag(e);
  });

  return { root, draw, mark };
};
