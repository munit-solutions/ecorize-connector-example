import {
  DAY,
  germanMidnight,
  germanTime,
  HOUR,
  type GermanTime,
} from "./local-time.ts";
import { dice, drift, seed, wobble } from "./noise.ts";

// How the simulated plant uses energy: a metalworking plant in northern Germany with two production halls working two
// shifts on weekdays, a compressed-air station, an office building with a canteen, and gas heating. Every value is a
// function of time alone, so the same time always gets the same value. Times are Unix times in seconds.

export const QUARTER_HOUR = 15 * 60;

/**
 * What the plant used in one quarter hour. Energy is in whole Wh and air in whole tenths of a Nm³, so that sums are
 * exact: the main meter is exactly the sum of what is behind it, and readings are exactly the sum of the consumption.
 */
export interface QuarterHour {
  hall1Wh: number;
  /** With the dust extraction, which is part of hall 2. */
  hall2Wh: number;
  dustExtractionWh: number;
  compressorsWh: number;
  officeWh: number;
  /** Not read, as the meter of the canteen is offline, but part of what the main meter measures. */
  canteenWh: number;
  /** The outdoor lighting of the yard, which has no meter of its own: 9 kW while it's dark. */
  outdoorLightingWh: number;
  /** What the main meter measures: everything behind it, and some more that has no meter of its own. */
  mainWh: number;
  powerFactor: number;
  airDeciNm3: number;
  /** The good parts made in hall 1. */
  pieces: number;
}

const seeds = {
  weather: seed("weather"),
  weatherHours: seed("weather-hours"),
  orders: seed("orders"),
  saturdays: seed("saturday-shifts"),
  pieces: seed("pieces"),
  hall1: seed("hall-1"),
  hall2: seed("hall-2"),
  dustExtraction: seed("dust-extraction"),
  leaks: seed("leaks"),
  office: seed("office"),
  canteen: seed("canteen"),
  rest: seed("rest"),
  powerFactor: seed("power-factor"),
  gas: seed("gas"),
};

const YEAR = 365.25 * DAY;
// The coldest day of the year, on average.
const COLDEST = Date.UTC(2025, 0, 20) / 1000;

/** -1 in the middle of winter to 1 in the middle of summer. */
const season = (time: number) =>
  -Math.cos((2 * Math.PI * (time - COLDEST)) / YEAR);

// Solar time in the north of Germany is about 40 minutes ahead of UTC.
const solarHour = (time: number) => (time / HOUR + 0.65) % 24;

/** The outdoor temperature at a time, in °C: the seasons, day and night, and the weather of the last few days. */
export function outdoorTemperature(time: number) {
  const summer = season(time);
  const seasonal = 9.5 + 8.5 * summer;
  // Coldest just before sunrise, warmest in the afternoon, and more so in summer.
  const dayAndNight =
    (3 + summer) * -Math.cos((2 * Math.PI * (solarHour(time) - 4)) / 24);
  const weather =
    4 * drift(seeds.weather, time / (3.5 * DAY)) +
    1.2 * drift(seeds.weatherHours, time / (0.5 * DAY));
  return seasonal + dayAndNight + weather;
}

/** The average outdoor temperature of the hour that starts at `start`, in °C. */
export function hourlyTemperature(start: number) {
  let sum = 0;
  for (let quarter = 0; quarter < 4; quarter += 1)
    sum += outdoorTemperature(start + (quarter + 0.5) * QUARTER_HOUR);
  return sum / 4;
}

// Public holidays on fixed dates, and the plant closes between Christmas and New Year.
const isHoliday = ({ month, day }: GermanTime) =>
  (month === 1 && day === 1) ||
  (month === 5 && day === 1) ||
  (month === 10 && day === 3) ||
  (month === 12 && day >= 24);

const isWorkday = (time: GermanTime) =>
  time.weekday >= 1 && time.weekday <= 5 && !isHoliday(time);

// Some Saturdays, the early shift works to catch up on orders.
const isSaturdayShift = (time: GermanTime) =>
  time.weekday === 6 &&
  !isHoliday(time) &&
  dice(seeds.saturdays, time.dayNumber) < 0.25;

/** How busy production is: 0 outside the shifts, less in the breaks and at the start of a shift, else 1. */
function shiftActivity(time: GermanTime) {
  const { hour } = time;
  // The early shift from 06:00 to 14:00, and the late shift to 22:00.
  const end = isWorkday(time) ? 22 : isSaturdayShift(time) ? 14 : 6;
  if (hour < 6 || hour >= end) return 0;
  const isBreak =
    (hour >= 9 && hour < 9.25) ||
    (hour >= 12 && hour < 12.5) ||
    (hour >= 17 && hour < 17.25) ||
    (hour >= 19.5 && hour < 20);
  if (isBreak) return 0.35;
  const isShiftStart = hour < 6.25 || (hour >= 14 && hour < 14.25);
  return isShiftStart ? 0.7 : 1;
}

/** How much there is to produce, which changes with the orders from week to week: from about 0.65 to 1. */
const orderLevel = (time: GermanTime) =>
  0.83 + 0.17 * drift(seeds.orders, time.dayNumber / 9);

/** The hours of daylight, from about 8 in December to 16.5 in June. */
const isDark = (time: number) =>
  Math.abs(solarHour(time) - 12) > (12.2 + 4.3 * season(time)) / 2;

// kW over a quarter hour, in Wh.
const wattHours = (kW: number) => Math.round(kW * 250);

/** What the plant used in the quarter hour that starts at `start`. */
export function quarterHour(start: number): QuarterHour {
  const middle = start + QUARTER_HOUR / 2;
  const time = germanTime(middle);
  const n = start / QUARTER_HOUR;
  const workday = isWorkday(time);
  const activity = shiftActivity(time);
  const production = activity * orderLevel(time);
  const temperature = outdoorTemperature(middle);

  const pieces =
    activity > 0
      ? Math.round(118 * production * (1 + 0.06 * wobble(seeds.pieces, n)))
      : 0;

  // Hall 1 machines parts on CNC machines: its electricity follows the pieces it makes, over a base load that drops
  // further on weekends.
  const hall1Kw =
    (activity > 0 ? 48 + 3.1 * pieces : workday ? 31 : 22) *
    (1 + 0.025 * wobble(seeds.hall1, n));

  // Hall 2 assembles them, with a dust extraction that runs with the shifts.
  const dustExtractionKw =
    activity > 0
      ? 41 + 4 * wobble(seeds.dustExtraction, n)
      : 2.4 + 0.2 * wobble(seeds.dustExtraction, n);
  const assemblyKw =
    (activity > 0 ? 26 + 150 * production : workday ? 17 : 12) *
    (1 + 0.03 * wobble(seeds.hall2, n));

  // Compressed air for both halls, and about 3 Nm³/min that leak from the network all the time, also on weekends.
  const leaksNm3PerMinute = 3.1 * (1 + 0.04 * wobble(seeds.leaks, n));
  const airNm3PerMinute = leaksNm3PerMinute + 0.045 * pieces + 3.2 * production;
  // About 0.118 kWh per Nm³, and the dryer.
  const compressorsKw = 4.5 + 0.118 * airNm3PerMinute * 60;

  // Offices from 07:00 to 18:00 on workdays, with cooling on hot afternoons.
  const occupancy =
    workday && time.hour >= 7 && time.hour < 18
      ? Math.sqrt(Math.sin((Math.PI * (time.hour - 7)) / 11)) *
        (time.hour >= 12 && time.hour < 13 ? 0.85 : 1)
      : 0;
  const coolingKw = occupancy > 0 ? 1.9 * Math.max(0, temperature - 21) : 0;
  const officeKw =
    (9 + 30 * occupancy + coolingKw) * (1 + 0.04 * wobble(seeds.office, n));

  // The canteen cooks for lunch.
  const canteenKw =
    (workday && time.hour >= 5.5 && time.hour < 14.5
      ? 6 + 30 * Math.exp(-(((time.hour - 11.25) / 1.6) ** 2))
      : 3.5) *
    (1 + 0.05 * wobble(seeds.canteen, n));

  // What has no meter of its own: the outdoor lighting, the gatehouse, the workshop.
  const outdoorLightingWh = isDark(middle) ? wattHours(9) : 0;
  const restKw = 6 + 1.5 * wobble(seeds.rest, n);

  const dustExtractionWh = wattHours(dustExtractionKw);
  const meters = {
    hall1Wh: wattHours(hall1Kw),
    hall2Wh: wattHours(assemblyKw) + dustExtractionWh,
    compressorsWh: wattHours(compressorsKw),
    officeWh: wattHours(officeKw),
    canteenWh: wattHours(canteenKw),
  };
  const mainWh =
    meters.hall1Wh +
    meters.hall2Wh +
    meters.compressorsWh +
    meters.officeWh +
    meters.canteenWh +
    outdoorLightingWh +
    wattHours(restKw);

  // Motors running at part load draw reactive power: the power factor is lower when less runs.
  const powerFactor = Math.min(
    0.985,
    0.79 +
      0.17 * Math.min(1, mainWh / 250 / 800) +
      0.004 * wobble(seeds.powerFactor, n),
  );

  return {
    ...meters,
    dustExtractionWh,
    outdoorLightingWh,
    mainWh,
    powerFactor: Math.round(powerFactor * 1000) / 1000,
    airDeciNm3: Math.round(airNm3PerMinute * 15 * 10),
    pieces,
  };
}

/** The calorific value of the gas, in kWh per m³ in the standard state. */
export const CALORIFIC_VALUE = 11.2;
/** Converts a volume at the meter's pressure and temperature into the standard state. */
export const CONVERSION_FACTOR = 0.9;

/**
 * The heating gas of a local day, by its number, in whole hundredths of a m³: hot water, and heating that follows the
 * heating degree days, the K below 15 °C of the day's average outdoor temperature.
 */
export function heatingGas(dayNumber: number) {
  const start = germanMidnight(dayNumber);
  const end = germanMidnight(dayNumber + 1);
  let sum = 0;
  for (let hour = start; hour < end; hour += HOUR)
    sum += hourlyTemperature(hour);
  const degreeDays = Math.max(0, 15 - sum / ((end - start) / HOUR));
  const time = germanTime(start + HOUR);
  const workday = isWorkday(time);
  // Lower at weekends, when the halls are kept cooler.
  const cubicMeters =
    ((workday ? 42 : 14) + 58 * degreeDays * (workday ? 1 : 0.8)) *
    (1 + 0.04 * wobble(seeds.gas, dayNumber));
  return Math.round(cubicMeters * 100);
}
