import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { simulatedDatabase } from "../test-helpers.ts";
import { heatingGas, hourlyTemperature } from "./consumption.ts";
import { germanMidnight, germanTime, HOUR } from "./local-time.ts";
import { meterIds } from "./plant.ts";
import {
  EPOCH,
  historyStart,
  openSimulatedDatabase,
  writeDueValues,
  writePlant,
} from "./simulator.ts";

const all = (database: DatabaseSync, sql: string) =>
  database.prepare(sql).all();

const readingsAndIntervals = (database: DatabaseSync) => ({
  readings: all(
    database,
    "SELECT * FROM readings ORDER BY meter_id, register_id, time",
  ),
  intervals: all(
    database,
    "SELECT * FROM intervals ORDER BY meter_id, register_id, start_time",
  ),
});

const seconds = (time: string) => Date.parse(time) / 1000;

describe("the simulator", () => {
  const twoWeeks = simulatedDatabase("2025-01-15T00:00:00Z");

  it("gives the same values for the same time, however often the database is written", () => {
    const inSteps = openSimulatedDatabase(":memory:");
    writePlant(inSteps);
    writeDueValues(inSteps, {
      from: EPOCH,
      now: seconds("2025-01-08T03:17:00Z"),
    });
    writeDueValues(inSteps, {
      from: EPOCH,
      now: seconds("2025-01-15T00:00:00Z"),
    });

    expect(readingsAndIntervals(inSteps)).toEqual(
      readingsAndIntervals(twoWeeks),
    );
    expect(
      readingsAndIntervals(simulatedDatabase("2025-01-15T00:00:00Z")),
    ).toEqual(readingsAndIntervals(twoWeeks));
  });

  it("gives the same readings when the history starts later", () => {
    const later = simulatedDatabase(
      "2025-01-15T00:00:00Z",
      seconds("2025-01-10T00:00:00Z"),
    );

    expect(
      all(later, "SELECT * FROM readings ORDER BY meter_id, register_id, time"),
    ).toEqual(
      all(
        twoWeeks,
        `SELECT * FROM readings WHERE time >= ${seconds("2025-01-10T00:00:00Z").toString()}
         ORDER BY meter_id, register_id, time`,
      ),
    );
  });

  it("has readings that only go up, by exactly the consumption in between", () => {
    const pairs = all(
      twoWeeks,
      `SELECT consumption.value AS consumption, after.value - before.value AS difference
       FROM intervals AS consumption
       JOIN readings AS before ON before.meter_id = consumption.meter_id AND before.register_id = '1-0:1.8.0'
         AND before.time = consumption.start_time
       JOIN readings AS after ON after.meter_id = consumption.meter_id AND after.register_id = '1-0:1.8.0'
         AND after.time = consumption.end_time
       WHERE consumption.register_id = '1-0:1.29.0'`,
    ) as { consumption: number; difference: number }[];

    // Five meters, two weeks of quarter hours.
    expect(pairs).toHaveLength(5 * 14 * 96);
    for (const { consumption, difference } of pairs) {
      expect(consumption).toBeGreaterThan(0);
      expect(difference).toBeCloseTo(consumption, 6);
    }
  });

  it("has a flow that is the volume of each quarter hour, per hour", () => {
    const pairs = all(
      twoWeeks,
      `SELECT flow.value AS flow, after.value - before.value AS volume
       FROM intervals AS flow
       JOIN readings AS before ON before.meter_id = flow.meter_id AND before.time = flow.start_time
       JOIN readings AS after ON after.meter_id = flow.meter_id AND after.time = flow.end_time
       WHERE flow.meter_id = '${meterIds.air}' AND flow.register_id = 'Q'`,
    ) as { flow: number; volume: number }[];

    expect(pairs).toHaveLength(14 * 96);
    for (const { flow, volume } of pairs)
      expect(flow / 4).toBeCloseTo(volume, 6);
  });

  it("measures more on the main meter than on the meters behind it", () => {
    const quarterHours = all(
      twoWeeks,
      `SELECT start_time,
         sum(CASE WHEN meter_id = '${meterIds.main}' THEN value END) AS main,
         sum(CASE WHEN meter_id != '${meterIds.main}' THEN value END) AS behind
       FROM intervals WHERE register_id = '1-0:1.29.0' GROUP BY start_time`,
    ) as { main: number; behind: number }[];

    expect(quarterHours).toHaveLength(14 * 96);
    for (const { main, behind } of quarterHours) {
      // The canteen, whose meter is offline, and what has no meter of its own.
      expect(main - behind).toBeGreaterThan(0);
      expect(main - behind).toBeLessThan(0.25 * main);
    }
  });

  it("estimates the outdoor lighting while it's dark", () => {
    const lighting = (time: string) =>
      (
        twoWeeks
          .prepare(
            "SELECT value FROM intervals WHERE meter_id = ? AND register_id = 'SCHAETZWERT' AND start_time = ?",
          )
          .get(meterIds.lighting, seconds(time)) as { value: number }
      ).value;

    expect(lighting("2025-01-10T12:00:00Z")).toBe(0);
    expect(lighting("2025-01-10T23:00:00Z")).toBe(2.25);
  });

  it("calculates the energy of the heating gas from its volume", () => {
    const days = all(
      twoWeeks,
      `SELECT energy.value AS kWh, after.value - before.value AS cubicMeters
       FROM intervals AS energy
       JOIN readings AS before ON before.meter_id = energy.meter_id AND before.time = energy.start_time
       JOIN readings AS after ON after.meter_id = energy.meter_id AND after.time = energy.end_time
       WHERE energy.meter_id = '${meterIds.gas}' AND energy.register_id = 'WAERMEMENGE'`,
    ) as { kWh: number; cubicMeters: number }[];

    expect(days.length).toBeGreaterThan(10);
    for (const { kWh, cubicMeters } of days)
      expect(kWh).toBeCloseTo(cubicMeters * 0.9 * 11.2, 2);
  });

  it("writes no values for the offline meter", () => {
    expect(
      all(
        twoWeeks,
        `SELECT * FROM readings WHERE meter_id = '${meterIds.canteen}'`,
      ),
    ).toEqual([]);
  });

  it("uses more in the halls on workdays than on Sundays", () => {
    const day = (date: string, nextDate: string) =>
      (
        twoWeeks
          .prepare(
            `SELECT sum(value) AS kWh FROM intervals
             WHERE meter_id = ? AND register_id = '1-0:1.29.0' AND start_time >= ? AND start_time < ?`,
          )
          .get(
            meterIds.hall1,
            seconds(`${date}T00:00:00+01:00`),
            seconds(`${nextDate}T00:00:00+01:00`),
          ) as { kWh: number }
      ).kWh;

    // Monday and Sunday
    expect(day("2025-01-13", "2025-01-14")).toBeGreaterThan(
      5 * day("2025-01-12", "2025-01-13"),
    );
  });

  it("writes the gas reading of midnight the next morning at 06:00", () => {
    const lastGasReading = (now: string) => {
      const database = simulatedDatabase(now);
      const { time } = database
        .prepare("SELECT max(time) AS time FROM readings WHERE meter_id = ?")
        .get(meterIds.gas) as { time: number };
      return new Date(time * 1000).toISOString();
    };

    // 05:59 and 06:00 in Germany, at midnight 23:00 UTC.
    expect(lastGasReading("2025-01-10T04:59:00Z")).toBe(
      "2025-01-08T23:00:00.000Z",
    );
    expect(lastGasReading("2025-01-10T05:00:00Z")).toBe(
      "2025-01-09T23:00:00.000Z",
    );
  });

  it("uses more heating gas on colder days", () => {
    const days = Array.from({ length: 365 }, (_, index) => {
      const dayNumber = germanTime(EPOCH).dayNumber + index;
      const start = germanMidnight(dayNumber);
      let temperature = 0;
      for (let hour = 0; hour < 24; hour += 1)
        temperature += hourlyTemperature(start + hour * HOUR) / 24;
      return { temperature, gas: heatingGas(dayNumber) };
    });

    expect(
      correlation(days.map(({ temperature, gas }) => [temperature, gas])),
    ).toBeLessThan(-0.9);
  });

  it("starts the history on January 1 of the previous year", () => {
    expect(historyStart(seconds("2026-11-27T10:00:00Z"))).toBe(
      seconds("2025-01-01T00:00:00Z"),
    );
    expect(historyStart(seconds("2028-03-01T10:00:00Z"))).toBe(
      seconds("2027-01-01T00:00:00Z"),
    );
  });

  it("refuses to write into a database that isn't its own", () => {
    const path = join(mkdtempSync(join(tmpdir(), "meters-")), "other.db");
    const other = new DatabaseSync(path);
    other.exec("CREATE TABLE customers (id INTEGER)");
    other.close();

    expect(() => openSimulatedDatabase(path)).toThrow(
      "isn't a meter database of the simulator",
    );
  });
});

function correlation(pairs: [number, number][]) {
  const mean = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const xs = pairs.map(([x]) => x);
  const ys = pairs.map(([, y]) => y);
  const [meanX, meanY] = [mean(xs), mean(ys)];
  const covariance = mean(pairs.map(([x, y]) => (x - meanX) * (y - meanY)));
  const spread = (values: number[], valuesMean: number) =>
    Math.sqrt(mean(values.map((value) => (value - valuesMean) ** 2)));
  return covariance / (spread(xs, meanX) * spread(ys, meanY));
}
