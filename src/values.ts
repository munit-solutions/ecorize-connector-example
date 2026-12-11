import type { DatabaseSync } from "node:sqlite";
import { callEcorize, EcorizeError, type Ecorize } from "./ecorize.ts";
import { describe, reportMappingError } from "./errors.ts";
import type { Mapping } from "./heartbeat.ts";
import type { Log } from "./log.ts";
import { queryRows } from "./meter-database.ts";

// Step 3 of the protocol: the values, `POST /connector/mappings/{id}/values`.
//
// For each mapping the heartbeat hands out, the connector reads the values from where the mapping got to, and sends
// them one window at a time. Each request has:
//
// - `window`: the stretch of time the connector read, sent also when the source had no values in it. `to` tells ecorize
//   how far the connector has looked, which ecorize hands out as the mapping's `checkedUntil`.
// - `values`: every value the source has in the window, as points (`{ time, value }`) or intervals
//   (`{ startTime, endTime, value }`), as the mapping's `temporalType` says.
// - `clearWindow`: ecorize first removes what the data source has in the window, and then stores the values sent. So a
//   window sent again replaces itself: a request that timed out can simply be sent again, and a corrected reading
//   replaces the old one.
// - `status`: `in_sync` when the window reaches now, `catching_up` while there's more to send.
// - `revision`: the mapping's revision from the heartbeat. When a user changed the mapping meanwhile, ecorize ignores the
//   values and answers `ignored: true`, and the next heartbeat hands out the changed mapping.

const DAY_MS = 24 * 60 * 60 * 1000;

// At most 31 days per request: about 3,000 values of 15 minutes, a request of a few hundred kB.
const WINDOW_MS = 31 * DAY_MS;

// At most four windows per mapping in a cycle, so the long history of one mapping doesn't hold up the others. It
// continues in the next cycles.
const MAX_WINDOWS_PER_MAPPING = 4;

// How late a value may reach the meter database after its period ended, and still be sent. See `windowStart`.
const LATE_VALUES_MS = DAY_MS;

export interface PointValue {
  time: string;
  value: number;
}

export interface IntervalValue {
  startTime: string;
  endTime: string;
  value: number;
}

/** A window of time, in milliseconds since 1970. */
export interface Window {
  from: number;
  to: number;
  /** Whether the window ends now, rather than before. */
  reachesNow: boolean;
}

// What the connector needs to know about a mapped channel: the register, and its meter.
interface Channel {
  kind: "cumulative" | "per_period" | "average";
  reading_interval: number;
  status: "online" | "offline";
  status_message: string | null;
}

/**
 * Sends the values of the mappings, until the next heartbeat is due at `deadline`. The mappings that got furthest go
 * first: they're quick, and keep the newest values flowing while long histories wait their turn.
 */
export async function syncMappings(
  ecorize: Ecorize,
  database: DatabaseSync,
  mappings: Mapping[],
  { deadline, log }: { deadline: number; log: Log },
) {
  const furthestFirst = mappings.toSorted(
    (a, b) =>
      Date.parse(b.checkedUntil ?? b.requestedFrom) -
      Date.parse(a.checkedUntil ?? a.requestedFrom),
  );
  for (const [index, mapping] of furthestFirst.entries()) {
    // The heartbeat must go out on time, or ecorize considers the connector offline. The rest waits for the next cycle.
    if (Date.now() >= deadline) {
      log.warn("Out of time, the other mappings continue next cycle", {
        left: mappings.length - index,
      });
      return;
    }

    const mappingLog = log.with({
      mapping: mapping.id,
      device: mapping.deviceId,
      channel: mapping.channelId,
    });
    try {
      await syncMapping(ecorize, database, mapping, {
        deadline,
        log: mappingLog,
      });
    } catch (error) {
      // When ecorize can't be reached, refuses the API key or asks to slow down, the other mappings would fail the same
      // way: the cycle stops, and the connector waits before the next one.
      if (ecorize.signal.aborted || stopsTheCycle(error)) throw error;
      // Like a 500 for this mapping. It's tried again next cycle, from where it got.
      mappingLog.error("Sending values failed", { error: describe(error) });
    }
  }
}

const stopsTheCycle = (error: unknown) =>
  !(error instanceof EcorizeError) || [401, 403, 429].includes(error.status);

/** Reads the values of one mapping from where it got, and sends them, window by window. */
export async function syncMapping(
  ecorize: Ecorize,
  database: DatabaseSync,
  mapping: Mapping,
  { deadline, log }: { deadline: number; log: Log },
) {
  let channel: Channel | undefined;
  try {
    [channel] = queryRows<Channel>(
      database,
      `SELECT registers.kind, meters.reading_interval, meters.status, meters.status_message
       FROM registers JOIN meters ON meters.id = registers.meter_id
       WHERE registers.meter_id = ? AND registers.id = ?`,
      mapping.deviceId,
      mapping.channelId,
    );
  } catch (error) {
    await reportReadError(ecorize, mapping, error, log);
    return;
  }

  if (!channel) {
    await reportMappingError(
      ecorize,
      mapping,
      "error_not_found",
      `The meter database has no register ${mapping.channelId} on meter ${mapping.deviceId}.`,
    );
    log.warn("Channel not found, reported it");
    return;
  }
  if (channel.status === "offline") {
    // The meter delivers no values. Reporting it tells the user why its data source stays empty.
    await reportMappingError(
      ecorize,
      mapping,
      "error_other",
      `Meter ${mapping.deviceId} is offline: ${channel.status_message ?? "the meter database gives no reason."}`,
    );
    log.warn("Meter offline, reported it");
    return;
  }
  if (channel.kind === "cumulative" && mapping.temporalType === "interval") {
    // Can't happen while the channel fixes its temporal type to points, but the database may have changed since.
    await reportMappingError(
      ecorize,
      mapping,
      "error_other",
      `Register ${mapping.channelId} of meter ${mapping.deviceId} holds meter readings, which are points. Import the channel again.`,
    );
    log.warn("Channel can't be sent as intervals, reported it");
    return;
  }

  let from = windowStart(mapping, channel.reading_interval);
  // A user may want the values from a time that hasn't come yet.
  if (from > Date.now()) return;

  for (
    let windows = 0;
    windows < MAX_WINDOWS_PER_MAPPING && Date.now() < deadline;
    windows += 1
  ) {
    const window = nextWindow(from, Date.now());
    let values: PointValue[] | IntervalValue[];
    let next: number;
    try {
      values = readValues(database, mapping, channel.kind, window);
      next = nextWindowStart(database, mapping, channel.kind, window);
    } catch (error) {
      await reportReadError(ecorize, mapping, error, log);
      return;
    }
    const status = window.reachesNow ? "in_sync" : "catching_up";

    let answer: ValuesAnswer;
    try {
      answer = await sendValues(ecorize, mapping, { window, values, status });
    } catch (error) {
      if (
        error instanceof EcorizeError &&
        (error.status === 400 || error.status === 409)
      ) {
        // ecorize refused the values as they are, so sending them again would be refused again. Sending a later window
        // instead would skip them, so the mapping stops here, and the user sees why. After three reports, ecorize pauses
        // the mapping until a user retries it.
        await reportMappingError(
          ecorize,
          mapping,
          "error_rejected",
          describe(error),
        );
        log.error("ecorize refused the values, reported it", {
          error: describe(error),
        });
        return;
      }
      if (error instanceof EcorizeError && error.status === 404) {
        log.warn("The mapping is gone, like after a user deleted it");
        return;
      }
      throw error;
    }

    if (answer.ignored) {
      // A user changed the mapping since the heartbeat, like the time to import from. ecorize stored nothing.
      log.info(
        "The mapping changed meanwhile, the next heartbeat hands it out",
      );
      return;
    }
    log.info("Values sent", {
      from: iso(window.from),
      to: iso(window.to),
      values: values.length,
      ingested: answer.ingested,
      // What the window had in ecorize before, which the values sent replace.
      removed: answer.removed,
      status,
    });
    if (window.reachesNow) return;
    // Catching up: the next window right away.
    from = next;
  }
}

/**
 * Where the next window starts while catching up: where the last one ended, or at the start of an interval that reaches
 * past its end. Neither window would hold that interval whole, so it would never be sent. Like a day of the gas meter's
 * energy, which starts at midnight in Germany, while a window that started at midnight in winter ends at 23:00 UTC in
 * summer, an hour into the day.
 */
function nextWindowStart(
  database: DatabaseSync,
  mapping: Mapping,
  kind: Channel["kind"],
  window: Window,
) {
  if (kind === "cumulative" || mapping.temporalType !== "interval") {
    return window.to;
  }
  const [reachingPast] = queryRows<{ start_time: number | null }>(
    database,
    `SELECT MIN(start_time) AS start_time FROM intervals
     WHERE meter_id = ? AND register_id = ? AND start_time < ? AND end_time > ?`,
    mapping.deviceId,
    mapping.channelId,
    window.to / 1000,
    window.to / 1000,
  );
  const start =
    reachingPast?.start_time == null ? null : reachingPast.start_time * 1000;
  // An interval longer than a window can't fit in one, so the next window doesn't go back for it.
  return start !== null && start > window.from ? start : window.to;
}

/**
 * Where the first window of a mapping in a cycle starts: at the newest value the connector sent, so values that reach
 * the meter database late are still sent, but at most a day and one reading interval before where the connector already
 * looked, and never before the time the user wants the values from:
 *
 *     from = max(requestedFrom, newestValueAt, checkedUntil − readingInterval − 1 day)
 *
 * - Before the first window, there's neither a newest value nor a `checkedUntil`: it starts at `requestedFrom`.
 * - When the values arrive as they're measured, it starts at the newest value, which is about where it looked last.
 * - The gas meter is read at midnight, but its reading only reaches the meter database at 06:00. Meanwhile the
 *   connector looked past midnight and found nothing. As the window starts at the newest reading, of the midnight
 *   before, the next windows still find the new reading once it's there.
 * - When a meter delivers nothing for longer, like one that was switched off for a month, the window doesn't start at
 *   its last reading forever, which would read the whole gap again in every cycle: it starts a day and a reading
 *   interval before where the connector looked. A value that reaches the database later than that isn't sent.
 * - When a user changes a mapping, like the time to import from, ecorize removes its values and hands it out without
 *   a newest value and `checkedUntil` again: it starts over at the new `requestedFrom`.
 */
export function windowStart(mapping: Mapping, readingIntervalSeconds: number) {
  return Math.max(
    Date.parse(mapping.requestedFrom),
    mapping.newestValueAt === null
      ? -Infinity
      : Date.parse(mapping.newestValueAt),
    mapping.checkedUntil === null
      ? -Infinity
      : Date.parse(mapping.checkedUntil) -
          readingIntervalSeconds * 1000 -
          LATE_VALUES_MS,
  );
}

/** The next window to send: from `from`, 31 days long at most, and never past now. */
export function nextWindow(from: number, now: number): Window {
  const to = Math.min(from + WINDOW_MS, now);
  return { from, to, reachesNow: to === now };
}

/**
 * Reads the values of a mapping in a window from the meter database, in the shape of the mapping's temporal type:
 * exactly the values `clearWindow` clears in ecorize, so the window holds what the source has in it, no more and no
 * less. Times in the database are Unix times in seconds; ecorize takes ISO 8601 timestamps in UTC.
 */
export function readValues(
  database: DatabaseSync,
  mapping: Mapping,
  kind: Channel["kind"],
  window: Window,
): PointValue[] | IntervalValue[] {
  const parameters = [
    mapping.deviceId,
    mapping.channelId,
    window.from / 1000,
    window.to / 1000,
  ];

  if (kind === "cumulative") {
    // Meter readings are points: the ones in the window, at its start and end included.
    const rows = queryRows<{ time: number; value: number }>(
      database,
      `SELECT time, value FROM readings
       WHERE meter_id = ? AND register_id = ? AND time >= ? AND time <= ?
       ORDER BY time`,
      ...parameters,
    );
    return rows.map(({ time, value }) => ({ time: iso(time * 1000), value }));
  }

  if (mapping.temporalType === "interval") {
    // The intervals that lie within the window.
    const rows = queryRows<{
      start_time: number;
      end_time: number;
      value: number;
    }>(
      database,
      `SELECT start_time, end_time, value FROM intervals
       WHERE meter_id = ? AND register_id = ? AND start_time >= ? AND end_time <= ?
       ORDER BY start_time`,
      ...parameters,
    );
    return rows.map((row) => ({
      startTime: iso(row.start_time * 1000),
      endTime: iso(row.end_time * 1000),
      value: row.value,
    }));
  }

  // The user chose points for a channel of intervals, like the average power of each 15 minutes. Each interval is sent
  // as a point at its end, when it was complete: the ones that end in the window, at its start and end included.
  const rows = queryRows<{ end_time: number; value: number }>(
    database,
    `SELECT end_time, value FROM intervals
     WHERE meter_id = ? AND register_id = ? AND end_time >= ? AND end_time <= ?
     ORDER BY end_time`,
    ...parameters,
  );
  return rows.map(({ end_time: endTime, value }) => ({
    time: iso(endTime * 1000),
    value,
  }));
}

interface ValuesAnswer {
  /** True when a user changed the mapping since the heartbeat: ecorize stored nothing. */
  ignored: boolean;
  /** How many values ecorize stored. */
  ingested: number;
  /** How many values the data source had in the window, which the ones sent replace. */
  removed: number;
}

async function sendValues(
  ecorize: Ecorize,
  mapping: Mapping,
  {
    window,
    values,
    status,
  }: {
    window: Window;
    values: PointValue[] | IntervalValue[];
    status: "in_sync" | "catching_up";
  },
) {
  return await callEcorize<ValuesAnswer>(
    ecorize,
    "POST",
    `/connector/mappings/${encodeURIComponent(mapping.id)}/values`,
    {
      revision: mapping.revision,
      window: { from: iso(window.from), to: iso(window.to) },
      status,
      temporalType: mapping.temporalType,
      values,
      // Replaces what the data source has in the window with the values sent: the intervals that lie within it, or the
      // points in it, at its start and end included, like `readValues` reads them. Without `onConflict`, ecorize
      // refuses values that collide with values the data source has outside the window, which can't happen here.
      clearWindow:
        mapping.temporalType === "interval"
          ? true
          : { from: "inclusive", to: "inclusive" },
    },
  );
}

async function reportReadError(
  ecorize: Ecorize,
  mapping: Mapping,
  error: unknown,
  log: Log,
) {
  await reportMappingError(
    ecorize,
    mapping,
    "error_other",
    `Reading the meter database failed: ${describe(error)}`,
  );
  log.error("Reading the meter database failed, reported it", {
    error: describe(error),
  });
}

const iso = (milliseconds: number) => new Date(milliseconds).toISOString();
