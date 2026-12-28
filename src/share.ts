import { ALIKE_HOURS } from './place';
import { dayLength, solarDeclination } from './sun';

/** A share of the land or the sea, rounded the way a person would say it. */
export const formatShare = (share: number): string => {
  const percent = share * 100;
  if (percent >= 99.5) return 'All';
  if (percent < 0.1) return 'Under 0.1 %';
  return `${percent < 10 ? percent.toFixed(1) : percent.toFixed(0)} %`;
};

/** The share of the Earth where the day is as long as this, give or take the tolerance. */
export const shareOfDaylight = (hours: number, dayOfYear: number): number => {
  const declination = solarDeclination(dayOfYear);
  let near = 0;
  let all = 0;
  for (let lat = -89.875; lat < 90; lat += 0.25) {
    const area = Math.cos((lat * Math.PI) / 180);
    all += area;
    if (Math.abs(dayLength(lat, declination) - hours) <= ALIKE_HOURS) near += area;
  }
  return near / all;
};
