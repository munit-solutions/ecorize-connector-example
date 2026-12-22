import { existsSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Log } from "../log.ts";
import { queryRows } from "../meter-database.ts";
import {
  CALORIFIC_VALUE,
  CONVERSION_FACTOR,
  heatingGas,
  hourlyTemperature,
  QUARTER_HOUR,
  quarterHour,
  type QuarterHour,
} from "./consumption.ts";
import { germanMidnight, germanTime, HOUR } from "./local-time.ts";
import {
  locations,
  meterIds,
  meters,
  registers,
  type RegisterRow,
} from "./plant.ts";

// The simulator plays the customer's meter system: it creates the meter database, fills it with the plant's history,
// and then keeps adding every value once its time has passed. It isn't part of the connector, which only reads the
// database. Times are Unix times in seconds.

/** The tables of the meter database. Times are Unix times in seconds, in UTC. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES locations (id),
  name TEXT NOT NULL,
  kind TEXT CHECK (kind IN ('site', 'building', 'distribution_board'))
);

CREATE TABLE IF NOT EXISTS meters (
  id TEXT PRIMARY KEY, -- The meter number
  location_id TEXT REFERENCES locations (id),
  name TEXT NOT NULL,
  medium TEXT,
  manufacturer TEXT,
  serial_number TEXT,
  ct_ratio REAL,
  rated_current REAL, -- A
  calibrated INTEGER NOT NULL, -- 0 or 1
  calibration_due TEXT, -- YYYY-MM-DD
  installed_at TEXT, -- ISO 8601 timestamp with an offset
  reading_interval INTEGER NOT NULL, -- Seconds
  status TEXT NOT NULL CHECK (status IN ('online', 'offline')),
  status_message TEXT
);

CREATE TABLE IF NOT EXISTS registers (
  meter_id TEXT NOT NULL REFERENCES meters (id),
  id TEXT NOT NULL, -- The OBIS code, or the register's own code
  name TEXT NOT NULL,
  unit TEXT,
  -- cumulative: readings that only go up. per_period: what each period used or made. average: the average of each period.
  kind TEXT NOT NULL CHECK (kind IN ('cumulative', 'per_period', 'average')),
  -- measured: read from the meter. estimated: estimated by the meter system. calculated: worked out from other values.
  -- NULL: the meter system doesn't know how the values came about.
  origin TEXT CHECK (origin IN ('measured', 'estimated', 'calculated')),
  obis_code TEXT,
  PRIMARY KEY (meter_id, id)
);

-- The readings of cumulative registers.
CREATE TABLE IF NOT EXISTS readings (
  meter_id TEXT NOT NULL,
  register_id TEXT NOT NULL,
  time INTEGER NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (meter_id, register_id, time),
  FOREIGN KEY (meter_id, register_id) REFERENCES registers (meter_id, id)
) WITHOUT ROWID;

-- The values of per_period and average registers.
CREATE TABLE IF NOT EXISTS intervals (
  meter_id TEXT NOT NULL,
  register_id TEXT NOT NULL,
  start_time INTEGER NOT NULL,
  end_time INTEGER NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (meter_id, register_id, start_time),
  FOREIGN KEY (meter_id, register_id) REFERENCES registers (meter_id, id)
) WITHOUT ROWID;
`;

// Goes up when the simulated data changes, so a database of an older version isn't continued with different data.
const DATA_VERSION = 4;

/**
 * Where the readings of cumulative registers start from their `initial` value. The history in the database starts
 * later, but the readings in it are always the same, whenever it starts.
 */
export const EPOCH = Date.UTC(2025, 0, 1) / 1000;

/** Where the history in the database starts: on January 1 of the previous year. */
export const historyStart = (now: number) =>
  Math.max(
    EPOCH,
    Date.UTC(new Date(now * 1000).getUTCFullYear() - 1, 0, 1) / 1000,
  );

interface Grid<Period> {
  /** The start of the first period that starts at `time` or later. */
  first: (time: number) => number;
  /** The end of the period that starts at `start`. */
  end: (start: number) => number;
  /** How long after a period ends its values reach the database. */
  delay: number;
  /** What happened in a period, worked out once for all its registers. */
  period: (start: number) => Period;
  registers: {
    meterId: string;
    registerId: string;
    /** What the register shows for the period. Divided by `scale`, it's the value in the database. */
    value: (period: Period) => number;
    scale: number;
    /** The reading of a cumulative register at the `EPOCH`. */
    initial?: number;
  }[];
}

const quarterHours: Grid<QuarterHour> = {
  first: (time) => Math.ceil(time / QUARTER_HOUR) * QUARTER_HOUR,
  end: (start) => start + QUARTER_HOUR,
  delay: 0,
  period: quarterHour,
  registers: [
    ...energy(meterIds.main, (q) => q.mainWh, 3_841_227.415),
    // The average power of a quarter hour in kW is its Wh / 250.
    {
      meterId: meterIds.main,
      registerId: "1-0:1.4.0",
      value: (q) => q.mainWh,
      scale: 250,
    },
    {
      meterId: meterIds.main,
      registerId: "1-0:13.7.0",
      value: (q) => q.powerFactor,
      scale: 1,
    },
    ...energy(meterIds.hall1, (q) => q.hall1Wh, 1_903_554.208),
    ...energy(meterIds.hall2, (q) => q.hall2Wh, 846_112.93),
    ...energy(meterIds.compressors, (q) => q.compressorsWh, 512_406.077),
    ...energy(meterIds.office, (q) => q.officeWh, 233_918.66),
    {
      meterId: meterIds.canteen,
      registerId: "1-0:1.8.0",
      value: (q) => q.canteenWh,
      scale: 1000,
      initial: 98_345.115,
    },
    {
      meterId: meterIds.air,
      registerId: "V",
      value: (q) => q.airDeciNm3,
      scale: 10,
      initial: 9_844_213.4,
    },
    // The average flow of a quarter hour in Nm³/h is its tenths of a Nm³ / 2.5.
    {
      meterId: meterIds.air,
      registerId: "Q",
      value: (q) => q.airDeciNm3,
      scale: 2.5,
    },
    {
      meterId: meterIds.production,
      registerId: "GUT",
      value: (q) => q.pieces,
      scale: 1,
    },
    {
      meterId: meterIds.portable,
      registerId: "1-0:1.4.0",
      value: (q) => q.dustExtractionWh,
      scale: 250,
    },
    {
      meterId: meterIds.lighting,
      registerId: "SCHAETZWERT",
      value: (q) => q.outdoorLightingWh,
      scale: 1000,
    },
  ],
};

function energy(
  meterId: string,
  value: (q: QuarterHour) => number,
  initial: number,
): Grid<QuarterHour>["registers"] {
  return [
    { meterId, registerId: "1-0:1.8.0", value, scale: 1000, initial },
    { meterId, registerId: "1-0:1.29.0", value, scale: 1000 },
  ];
}

const hours: Grid<number> = {
  first: (time) => Math.ceil(time / HOUR) * HOUR,
  end: (start) => start + HOUR,
  delay: 0,
  period: hourlyTemperature,
  registers: [
    {
      meterId: meterIds.weather,
      registerId: "TA",
      value: (temperature) => Math.round(temperature * 10),
      scale: 10,
    },
  ],
};

// Local days, from midnight to midnight. The gas meter is read at midnight, and its reading reaches the database the
// next morning at 06:00.
const dayNumber = (time: number) => germanTime(time).dayNumber;
const days: Grid<number> = {
  first: (time) => {
    const midnight = germanMidnight(dayNumber(time));
    return midnight >= time ? midnight : germanMidnight(dayNumber(time) + 1);
  },
  end: (start) => germanMidnight(dayNumber(start) + 1),
  delay: 6 * HOUR,
  period: (start) => heatingGas(dayNumber(start)),
  registers: [
    {
      meterId: meterIds.gas,
      registerId: "7-0:3.0.0",
      value: (centiCubicMeters) => centiCubicMeters,
      scale: 100,
      initial: 1_204_388.27,
    },
    // The energy of the day's gas in whole Wh: its volume in the standard state, times the calorific value.
    {
      meterId: meterIds.gas,
      registerId: "WAERMEMENGE",
      value: (centiCubicMeters) =>
        Math.round(centiCubicMeters * 10 * CONVERSION_FACTOR * CALORIFIC_VALUE),
      scale: 1000,
    },
  ],
};

/**
 * Opens the meter database to write it, and creates its tables. Refuses a database that isn't one of the simulator,
 * so it never writes into anything else.
 */
export function openSimulatedDatabase(path: string) {
  if (path !== ":memory:" && existsSync(path)) {
    const existing = new DatabaseSync(path, { readOnly: true });
    const [{ user_version: version } = { user_version: 0 }] = queryRows<{
      user_version: number;
    }>(existing, "PRAGMA user_version");
    const [{ tables } = { tables: 0 }] = queryRows<{ tables: number }>(
      existing,
      "SELECT count(*) AS tables FROM sqlite_schema",
    );
    existing.close();
    if (version === 0 && tables > 0)
      throw new Error(
        `${path} isn't a meter database of the simulator. Choose another DATABASE_PATH.`,
      );
    // A database of another version of the simulator is created again: its data is generated anyway.
    if (version !== 0 && version !== DATA_VERSION)
      for (const file of [path, `${path}-wal`, `${path}-shm`])
        rmSync(file, { force: true });
  }

  const database = new DatabaseSync(path, { timeout: 5000 });
  // WAL lets the connector read while the simulator writes.
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    ${SCHEMA}
    PRAGMA user_version = ${DATA_VERSION.toString()};
  `);
  return database;
}

/** Writes the locations, meters and registers of the plant. */
export function writePlant(database: DatabaseSync) {
  const insertLocation = database.prepare(
    "INSERT OR REPLACE INTO locations VALUES (:id, :parent_id, :name, :kind)",
  );
  const insertMeter = database.prepare(`
    INSERT OR REPLACE INTO meters VALUES (
      :id, :location_id, :name, :medium, :manufacturer, :serial_number, :ct_ratio, :rated_current, :calibrated,
      :calibration_due, :installed_at, :reading_interval, :status, :status_message
    )
  `);
  const insertRegister = database.prepare(
    "INSERT OR REPLACE INTO registers VALUES (:meter_id, :id, :name, :unit, :kind, :origin, :obis_code)",
  );
  transaction(database, () => {
    for (const location of locations) insertLocation.run({ ...location });
    for (const meter of meters) insertMeter.run({ ...meter });
    for (const register of registers) insertRegister.run({ ...register });
  });
}

export interface Written {
  readings: number;
  intervals: number;
}

/**
 * Writes every value whose time has passed by `now` that the database doesn't have yet, from `from` on, in one
 * transaction: the connector sees all of them or none. Offline meters don't get values.
 */
export function writeDueValues(
  database: DatabaseSync,
  { from, now }: { from: number; now: number },
): Written {
  const written: Written = { readings: 0, intervals: 0 };
  transaction(database, () => {
    for (const counts of [
      writeGrid(database, quarterHours, { from, now }),
      writeGrid(database, hours, { from, now }),
      writeGrid(database, days, { from, now }),
    ]) {
      written.readings += counts.readings;
      written.intervals += counts.intervals;
    }
  });
  return written;
}

function writeGrid<Period>(
  database: DatabaseSync,
  grid: Grid<Period>,
  { from, now }: { from: number; now: number },
): Written {
  const insertReading = database.prepare(
    "INSERT INTO readings VALUES (?, ?, ?, ?)",
  );
  const insertInterval = database.prepare(
    "INSERT INTO intervals VALUES (?, ?, ?, ?, ?)",
  );
  const written: Written = { readings: 0, intervals: 0 };

  // Where each register continues: after what the database has, or at the start.
  const states = grid.registers
    .filter(
      ({ meterId }) =>
        meters.find(({ id }) => id === meterId)?.status === "online",
    )
    .map((register) => {
      const { kind } = registerRow(register.meterId, register.registerId);
      if (kind === "cumulative") {
        const [last] = queryRows<{ time: number; value: number }>(
          database,
          "SELECT time, value FROM readings WHERE meter_id = ? AND register_id = ? ORDER BY time DESC LIMIT 1",
          register.meterId,
          register.registerId,
        );
        return {
          ...register,
          kind,
          next: last?.time ?? grid.first(EPOCH),
          total: Math.round(
            (last?.value ?? register.initial ?? 0) * register.scale,
          ),
          lastTime: last?.time,
        };
      }
      const [last] = queryRows<{ end_time: number }>(
        database,
        "SELECT end_time FROM intervals WHERE meter_id = ? AND register_id = ? ORDER BY start_time DESC LIMIT 1",
        register.meterId,
        register.registerId,
      );
      return {
        ...register,
        kind,
        next: last?.end_time ?? grid.first(from),
        total: 0,
        lastTime: last?.end_time,
      };
    });
  if (states.length === 0) return written;

  for (
    let start = Math.min(...states.map(({ next }) => next));
    grid.end(start) + grid.delay <= now;
    start = grid.end(start)
  ) {
    const end = grid.end(start);
    const period = grid.period(start);
    for (const state of states) {
      if (state.next > start) continue;
      const value = state.value(period);
      if (state.kind === "cumulative") {
        // The first reading, before anything was used.
        if (state.lastTime === undefined && start >= from) {
          insertReading.run(
            state.meterId,
            state.registerId,
            start,
            state.total / state.scale,
          );
          written.readings += 1;
          state.lastTime = start;
        }
        state.total += value;
        if (end >= from) {
          insertReading.run(
            state.meterId,
            state.registerId,
            end,
            state.total / state.scale,
          );
          written.readings += 1;
          state.lastTime = end;
        }
      } else if (start >= from) {
        insertInterval.run(
          state.meterId,
          state.registerId,
          start,
          end,
          value / state.scale,
        );
        written.intervals += 1;
      }
      state.next = end;
    }
  }
  return written;
}

function registerRow(meterId: string, registerId: string): RegisterRow {
  const row = registers.find(
    (register) => register.meter_id === meterId && register.id === registerId,
  );
  if (!row)
    throw new Error(`The plant has no register ${registerId} on ${meterId}`);
  return row;
}

function transaction(database: DatabaseSync, write: () => void) {
  database.exec("BEGIN");
  try {
    write();
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

const nowInSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Creates the meter database at `path` and fills it with the history up to now, then adds the new values every
 * `appendEveryMs` until the signal aborts. Returns once the history is written.
 */
export function startSimulator({
  path,
  log,
  signal,
  appendEveryMs = 10_000,
}: {
  path: string;
  log: Log;
  signal: AbortSignal;
  appendEveryMs?: number;
}) {
  const started = performance.now();
  const database = openSimulatedDatabase(path);
  const from = historyStart(nowInSeconds());
  writePlant(database);
  const written = writeDueValues(database, { from, now: nowInSeconds() });
  // Moves what the WAL holds into the database file, so the file has its real size.
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  log.info("Meter database ready", {
    path,
    from: new Date(from * 1000).toISOString(),
    ...written,
    seconds: Math.round(performance.now() - started) / 1000,
    megabytes: Math.round(statSync(path).size / 100_000) / 10,
  });

  const timer = setInterval(() => {
    try {
      const appended = writeDueValues(database, { from, now: nowInSeconds() });
      if (appended.readings + appended.intervals > 0)
        log.info("Values added", { ...appended });
    } catch (error) {
      log.error("Adding values failed", { error: String(error) });
    }
  }, appendEveryMs);
  signal.addEventListener(
    "abort",
    () => {
      clearInterval(timer);
      database.close();
    },
    { once: true },
  );
}
