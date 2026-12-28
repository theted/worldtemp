/**
 * Session state kept in localStorage: where the camera is, and how the globe is configured.
 *
 * Every read and write is wrapped, because `localStorage` does not merely return null when it is
 * unavailable — accessing it *throws* in a private window or with site data blocked, and a throw
 * during startup would take the whole app down for a convenience feature.
 */

import type { SeaTone } from './globe';
import type { Place } from './place';
import { today } from './calendar';

const KEY = 'worldtemp.state.v1';

export interface SavedState {
  /** Camera position in world space; the orbit target is always the origin. */
  camera: [number, number, number];
  /** Continuous month, 0 = mid-January. */
  month: number;
  /** ISO date the state was written, so a stale month can be refreshed. */
  savedOn: string;
  /** Playback multiplier, 0.25–4. */
  speed: number;
  relative: boolean;
  palette: string;
  labels: boolean;
  borders: boolean;
  relief: boolean;
  ocean: boolean;
  seaTone: SeaTone;
  /** 0 (no stars) to 1 (the densest field). */
  starAmount: number;
  height: boolean;
  field: 'temperature' | 'daylight';
  /** The pinned place, or null when there is none. */
  place: Place | null;
  /** Whether everywhere like the pinned place is lit up. */
  alike: boolean;
}

const isFiniteTriple = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

const isPlace = (v: unknown): v is Place => {
  const { lon, lat } = (v ?? {}) as Partial<Place>;
  return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon!) <= 180 && Math.abs(lat!) <= 90;
};

export const loadState = (): Partial<SavedState> | null => {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedState>;
    if (typeof parsed !== 'object' || parsed === null) return null;
    // A malformed camera would strand the view somewhere unrecoverable, so drop just that field
    // rather than the whole state.
    if (!isFiniteTriple(parsed.camera)) delete parsed.camera;
    if (typeof parsed.month !== 'number' || !Number.isFinite(parsed.month)) delete parsed.month;
    // A speed of 0 would look like a frozen app rather than a saved preference, and one from a
    // future build with a wider range would drive the slider off its own track.
    if (typeof parsed.speed !== 'number' || !(parsed.speed > 0 && parsed.speed <= 8)) {
      delete parsed.speed;
    }
    if (
      typeof parsed.starAmount !== 'number' ||
      !(parsed.starAmount >= 0 && parsed.starAmount <= 1)
    ) {
      delete parsed.starAmount;
      // Stars were once only on or off. A saved "off" is still a clear wish, so it carries over.
      if ((parsed as { stars?: unknown }).stars === false) parsed.starAmount = 0;
    }
    if (!isPlace(parsed.place)) delete parsed.place;
    parsed.alike = parsed.alike === true;
    return parsed;
  } catch {
    return null;
  }
};

export const saveState = (state: SavedState): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private window, quota, or site data blocked — persistence is a nicety, not a requirement */
  }
};

/** Today where the visitor is, as `YYYY-MM-DD`. */
export const todayStamp = (): string => today().toISOString().slice(0, 10);
