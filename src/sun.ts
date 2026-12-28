/**
 * Sunrise, sunset and day length for a latitude and a day of the year.
 *
 * Reported in **local mean solar time** — the clock you would get by putting noon where the sun is
 * actually highest. That is a deliberate choice over civil time. A Stockholm sunrise "at 03:30" in
 * June says more about Sweden sitting an hour west of its own timezone, plus another hour of summer
 * time, than about the sky; strip both away and the number describes the place. It also means no
 * timezone database has to be shipped, and — pleasingly — no longitude is needed at all: the
 * geometry below depends only on latitude and the sun's declination.
 *
 * The sun's position is Meeus's low-accuracy method (Astronomical Algorithms, chapters 25 and 28),
 * good to a hundredth of a degree. It replaced Spencer's Fourier fit of 1971, which is what most sun
 * calculators use: the calendar has slipped against that fit since, by enough to put both solstices
 * a day late and to be over an hour out near the polar circles.
 */

const DEG = Math.PI / 180;

/**
 * Zenith angle of the sun's centre at the moment we call sunrise: 90.833°, not 90°.
 *
 * Two corrections push it past the geometric horizon. Atmospheric refraction lifts the sun's image
 * by about 34 arcminutes, so it is already visible while still geometrically below; and sunrise is
 * the first sight of the *upper limb*, another 16 arcminutes of semi-diameter. Together, 50′.
 */
export const SUNRISE_ZENITH_DEG = 90.833;
const SUNRISE_ZENITH = SUNRISE_ZENITH_DEG * DEG;

export type DayKind = 'normal' | 'midnight-sun' | 'polar-night';

export interface SunTimes {
  /** Local mean solar time of sunrise, in hours after midnight; null when the sun never rises. */
  sunrise: number | null;
  /** Local mean solar time of sunset, in hours after midnight; null when the sun never sets. */
  sunset: number | null;
  /** Hours between sunrise and sunset: 0 through a polar night, 24 under the midnight sun. */
  daylight: number;
  kind: DayKind;
}

/**
 * Cosine of the hour angle at which the sun reaches the sunrise zenith.
 *
 * The single place this formula is written down, because its two callers want opposite things from
 * it. `sunTimes` needs the out-of-range cases *preserved*: no solution means the sun's daily circle
 * never crosses the horizon, which is precisely how a polar night is detected. `dayLength` wants
 * them clamped, since 0 and 24 hours are the right answers there and it has no phrase to print.
 *
 * The denominator is floored rather than left to divide by zero at the poles, where cos(phi)
 * vanishes: the numerator's sign then carries the answer to the correct extreme on its own.
 */
const cosHourAngle = (latDeg: number, declination: number): number => {
  const phi = latDeg * DEG;
  return (
    (Math.cos(SUNRISE_ZENITH) - Math.sin(phi) * Math.sin(declination)) /
    Math.max(Math.cos(phi) * Math.cos(declination), 1e-6)
  );
};

/**
 * Hours between sunrise and sunset — the branchless twin of `sunTimes().daylight`.
 *
 * Takes a declination rather than a day of the year because it runs per sample over a whole
 * hemisphere, and the declination is constant across all of them. The globe's fragment shader
 * computes this identically; see FRAGMENT in globe.ts, which interpolates the same zenith constant.
 */
export const dayLength = (latDeg: number, declination: number): number => {
  const c = Math.min(Math.max(cosHourAngle(latDeg, declination), -1), 1);
  return (24 / Math.PI) * Math.acos(c);
};

/** The sun's declination in radians for a day of the year — the shader's `uDecl`. */
export const solarDeclination = (dayOfYear: number): number => solarGeometry(dayOfYear).declination;

/**
 * Days from the epoch J2000 to noon on 0 January 2026.
 *
 * The page shows a date and no year, so it needs a year to stand for all of them. The sun returns to
 * a point 5 h 49 min later on the calendar each year until a leap day puts it back, and 2026 sits
 * in the middle of that cycle: any other year is within half a day of it.
 */
const YEAR_START = (Date.UTC(2026, 0, 0, 12) - Date.UTC(2000, 0, 1, 12)) / 86400000;

/**
 * The sun's declination and the equation of time for a day, evaluated at noon.
 *
 * Both are functions of one angle: how far round its orbit the Earth is. Declination is why there
 * are seasons at all — it is the latitude the sun stands overhead, swinging ±23.44° across the
 * year. The equation of time is the gap between the sundial and a uniform clock, produced by the
 * orbit's eccentricity and the tilt together; it is what makes the analemma a figure of eight.
 */
const solarGeometry = (dayOfYear: number) => {
  const T = (YEAR_START + dayOfYear) / 36525;
  /** Mean longitude, mean anomaly, and the orbit's eccentricity. */
  const L = (280.46646 + 36000.76983 * T) * DEG;
  const M = (357.52911 + 35999.05029 * T) * DEG;
  const e = 0.016708634 - 0.000042037 * T;
  /** From where the sun would be on a circular orbit to where it is on the real one. */
  const centre =
    (1.914602 - 0.004817 * T) * Math.sin(M) + 0.019993 * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  const node = (125.04 - 1934.136 * T) * DEG;
  const longitude = L + (centre - 0.00569 - 0.00478 * Math.sin(node)) * DEG;
  const tilt = (23.439291 - 0.0130042 * T + 0.00256 * Math.cos(node)) * DEG;

  const y = Math.tan(tilt / 2) ** 2;
  const hourAngle =
    y * Math.sin(2 * L) -
    2 * e * Math.sin(M) +
    4 * e * y * Math.sin(M) * Math.cos(2 * L) -
    0.5 * y * y * Math.sin(4 * L) -
    1.25 * e * e * Math.sin(2 * M);

  return {
    declination: Math.asin(Math.sin(tilt) * Math.sin(longitude)),
    /** In minutes of time, four to the degree. */
    equationOfTime: (hourAngle / DEG) * 4,
  };
};

/** Sunrise, sunset and day length at a latitude on a given day of the year (1–365). */
export const sunTimes = (lat: number, dayOfYear: number): SunTimes => {
  const { declination: dec, equationOfTime: eot } = solarGeometry(dayOfYear);

  // Solar noon drifts around 12:00 by the equation of time: when the sundial runs ahead of the
  // clock the sun peaks early, so the correction is subtracted.
  const noon = 12 - eot / 60;

  // Where the sun's daily circle never crosses the horizon there is no solution, and that *is* the
  // polar case. Written negated so a NaN would fall into the polar-night branch rather than slip
  // through into acos() and poison the times.
  const cosHa = cosHourAngle(lat, dec);
  if (!(cosHa < 1)) {
    return { sunrise: null, sunset: null, daylight: 0, kind: 'polar-night' };
  }
  if (cosHa <= -1) {
    return { sunrise: null, sunset: null, daylight: 24, kind: 'midnight-sun' };
  }

  const halfDay = Math.acos(cosHa) / DEG / 15; // degrees of hour angle → hours, at 15°/h
  return {
    sunrise: wrapDay(noon - halfDay),
    sunset: wrapDay(noon + halfDay),
    daylight: halfDay * 2,
    kind: 'normal',
  };
};

/** Folds an hour-of-day back into [0, 24) — near the polar circles a time can fall off either end. */
const wrapDay = (hours: number): number => {
  return ((hours % 24) + 24) % 24;
};

/** An hour-of-day as 24-hour clock time: 5.7 → "05:42". */
export const formatClock = (hours: number): string => {
  let m = Math.round(wrapDay(hours) * 60);
  if (m === 1440) m = 0; // rounding up from 23:59:40 must land on midnight, not 24:00
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** A span of hours as "14h 16m", the way a day length reads. */
export const formatDuration = (hours: number): string => {
  const m = Math.round(hours * 60);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};
