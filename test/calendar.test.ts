import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dateToMonth, dayToDateLabel, monthToDateLabel, monthToDayOfYear } from '../src/calendar';

const LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const days = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2001, 0, i + 1)));

test('every day of the year survives the trip to the month axis and back', () => {
  for (const [i, day] of days.entries()) {
    const month = dateToMonth(day, 12);
    assert.equal(monthToDayOfYear(month, 12), i + 1);
    const label = `${day.getUTCDate()} ${LABELS[day.getUTCMonth()]}`;
    assert.equal(monthToDateLabel(month, 12, LABELS), label);
    assert.equal(dayToDateLabel(i + 1, LABELS), label);
  }
});

test('"today" is the date on the visitor\'s own clock, on both sides of Greenwich', () => {
  const at = (zone: string, instant: string) =>
    execFileSync(
      process.execPath,
      ['--import', 'tsx', '-e', `import('./src/calendar.ts').then((c) => console.log(c.today(new Date('${instant}')).toISOString().slice(0, 10)))`],
      { env: { ...process.env, TZ: zone }, encoding: 'utf8' },
    ).trim();
  // Six in the evening in Los Angeles is already tomorrow in Greenwich.
  assert.equal(at('America/Los_Angeles', '2026-12-28T02:00:00Z'), '2026-12-27');
  // Half past midnight in Stockholm is still yesterday there.
  assert.equal(at('Europe/Stockholm', '2026-12-27T23:30:00Z'), '2026-12-28');
});
