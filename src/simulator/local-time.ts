// German local time (CET in winter, CEST in summer), worked out by hand rather than from the time zone data of the
// system, so the simulated data is the same on every machine. Times are Unix times in seconds.

export const MINUTE = 60;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Summer time runs from the last Sunday of March to the last Sunday of October, switching at 01:00 UTC on both days.
function lastSundayAt1Utc(year: number, month: number) {
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  return (
    Date.UTC(year, month, lastDay.getUTCDate() - lastDay.getUTCDay(), 1) / 1000
  );
}

/** How far German local time is ahead of UTC at a time, in seconds. */
export function germanOffset(time: number) {
  const year = new Date(time * 1000).getUTCFullYear();
  return time >= lastSundayAt1Utc(year, 2) && time < lastSundayAt1Utc(year, 9)
    ? 2 * HOUR
    : HOUR;
}

export interface GermanTime {
  /** The hours since local midnight, like 13.75 at 13:45. */
  hour: number;
  /** 0 for Sunday to 6 for Saturday. */
  weekday: number;
  /** 1 for January to 12 for December. */
  month: number;
  day: number;
  /** The number of the local day since January 1, 1970, to roll dice once per day. */
  dayNumber: number;
}

export function germanTime(time: number): GermanTime {
  const local = time + germanOffset(time);
  const date = new Date(local * 1000);
  const dayNumber = Math.floor(local / DAY);
  return {
    hour: (local - dayNumber * DAY) / HOUR,
    weekday: date.getUTCDay(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    dayNumber,
  };
}

/** The time of the local midnight that starts a local day. */
export function germanMidnight(dayNumber: number) {
  const wallClock = dayNumber * DAY;
  // Local midnight is at 22:00 or 23:00 UTC the day before. Two hours before the wall clock time, the offset is the one
  // at midnight, as the clocks only change at 01:00 UTC.
  return wallClock - germanOffset(wallClock - 2 * HOUR);
}
