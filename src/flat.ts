import type { Field } from './field';
import { dateToMonth, monthToDateLabel, monthToDayOfYear } from './calendar';
import { formatCelsius } from './fields';
import { formatLonLat } from './geo';
import { DEFAULT_PALETTE_ID, paletteById, rampAt, rampCss, zeroPosition } from './ramp';

/**
 * The same data as a flat map, for a browser that cannot draw the globe.
 *
 * Loaded only when it is needed. The raster is already a map of longitude by latitude, so all this
 * has to do is colour it in: no projection, and the same bytes the globe and its readout use.
 */

/** A fixed scale, wide enough for everywhere people live. Beyond it the end colours carry on. */
const [LO, HI] = [-40, 40];
const [W, H] = [1080, 540];

export const showFlatMap = (root: HTMLElement, field: Field, start: number) => {
  const { months, monthLabels, tMin, tMax } = field.meta;
  const palette = paletteById(DEFAULT_PALETTE_ID);
  const page = document.createElement('main');
  page.className = 'flat';
  page.innerHTML = `
    <h1 class="brand">Worldtemp</h1>
    <p>The globe needs WebGL 2, and this browser has it switched off or does not have it. Here is the
      same data as a flat map: the average temperature on any day of the year.</p>
    <canvas width="${W}" height="${H}" role="img"></canvas>
    <p class="flat__read" role="status"></p>
    <div class="flat__scale"><span>−40 °C</span><i></i><span>+40 °C</span></div>
    <label class="flat__year"><span class="date"></span>
      <input class="scrub" type="range" min="1" max="365" step="1" aria-label="day of the year"></label>`;
  root.replaceChildren(page);

  const canvas = page.querySelector('canvas')!;
  const read = page.querySelector<HTMLElement>('.flat__read')!;
  const out = page.querySelector<HTMLElement>('.date')!;
  const slider = page.querySelector('input')!;
  page.querySelector<HTMLElement>('i')!.style.background = rampCss(palette, zeroPosition(LO, HI));
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(W, H);
  const colours = Array.from({ length: 256 }, (_, byte) =>
    rampAt(palette.stops, (tMin + (byte / 255) * (tMax - tMin) - LO) / (HI - LO)),
  );

  let month = start;
  let drawn = NaN;
  const draw = () => {
    out.textContent = monthToDateLabel(month, months, monthLabels);
    slider.setAttribute('aria-valuetext', out.textContent);
    slider.style.setProperty('--progress', `${((Number(slider.value) - 1) / 364) * 100}%`);
    canvas.setAttribute('aria-label', `World map of the average temperature on ${out.textContent}`);
    if (!field.ready(month)) return field.want(month);
    if (month === drawn) return;
    drawn = month;
    for (let y = 0, i = 0; y < H; y++) {
      for (let x = 0; x < W; x++, i += 4) {
        const byte = field.sampleByte(((x + 0.5) / W) * 360 - 180, 90 - ((y + 0.5) / H) * 180, month);
        const [r, g, b] = colours[Math.round(byte)]!;
        image.data[i] = r;
        image.data[i + 1] = g;
        image.data[i + 2] = b;
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  };

  read.textContent = 'Point at the map, or tap it, to read a temperature.';
  const point = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    const [lon, lat] = [((e.clientX - r.left) / r.width) * 360 - 180, 90 - ((e.clientY - r.top) / r.height) * 180];
    if (!field.ready(month) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    const { celsius, isLand } = field.sampleAt(lon, lat, month);
    read.textContent = `${formatCelsius(celsius)} °C, ${isLand ? 'air over land' : 'sea surface'}, at ${formatLonLat(lon, lat)}`;
  };
  canvas.addEventListener('pointermove', point);
  canvas.addEventListener('pointerdown', point);
  slider.addEventListener('input', () => {
    month = dateToMonth(new Date(Date.UTC(2001, 0, Number(slider.value))), months);
    draw();
  });
  slider.value = String(monthToDayOfYear(month, months));
  field.onMonth(draw);
};
