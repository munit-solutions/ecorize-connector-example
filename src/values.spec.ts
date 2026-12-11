import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mapping } from "./heartbeat.ts";
import { meterIds } from "./simulator/plant.ts";
import { fakeEcorize, simulatedDatabase, testLog } from "./test-helpers.ts";
import {
  nextWindow,
  syncMapping,
  syncMappings,
  windowStart,
} from "./values.ts";

// Sunday, June 1, 2025, 05:30 in Germany.
const NOW = "2025-06-01T03:30:00.000Z";
const database = simulatedDatabase(NOW);
const ecorize = {
  url: "https://example.com",
  apiKey: "key",
  signal: new AbortController().signal,
};
const DAY = 24 * 60 * 60 * 1000;

const mapping = (overrides: Partial<Mapping> = {}): Mapping => ({
  id: "6f0f7c1e-8a1d-4c55-9a3b-2f1e0d9c8b7a",
  deviceId: meterIds.main,
  channelId: "1-0:1.8.0",
  requestedFrom: "2025-01-01T00:00:00.000Z",
  checkedUntil: "2025-06-01T03:29:00.000Z",
  newestValueAt: "2025-05-31T12:00:00.000Z",
  lastSyncedAt: "2025-06-01T03:29:01.000Z",
  temporalType: "point",
  revision: 7,
  ...overrides,
});

// A mapping before its first window.
const firstSync = {
  checkedUntil: null,
  newestValueAt: null,
  lastSyncedAt: null,
};

const sync = async (
  overrides: Partial<Mapping> = {},
  meterDatabase = database,
) => {
  await syncMapping(ecorize, meterDatabase, mapping(overrides), {
    deadline: Infinity,
    log: testLog().log,
  });
};

interface ValuesBody {
  revision: number;
  window: { from: string; to: string };
  status: string;
  temporalType: string;
  values: Record<string, string | number>[];
  clearWindow: unknown;
}

const bodies = (requests: { body: unknown }[]) =>
  requests.map(({ body }) => body as ValuesBody);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("where the windows of a mapping start", () => {
  const at = (time: string) => new Date(Date.parse(time)).toISOString();
  const start = (overrides: Partial<Mapping>, readingInterval = 900) =>
    new Date(windowStart(mapping(overrides), readingInterval)).toISOString();

  it("starts at the time the user wants the values from, before the first window", () => {
    expect(start(firstSync)).toBe(at("2025-01-01T00:00:00Z"));
  });

  it("continues at the newest value", () => {
    expect(
      start({
        checkedUntil: "2025-06-01T03:29:00Z",
        newestValueAt: "2025-06-01T03:15:00Z",
      }),
    ).toBe(at("2025-06-01T03:15:00Z"));
  });

  it("waits at the newest value for one that arrives late", () => {
    // The gas reading of midnight only arrives at 06:00, so the connector looked past midnight without finding it.
    expect(
      start(
        {
          checkedUntil: "2025-06-01T03:29:00Z",
          newestValueAt: "2025-05-30T22:00:00Z",
        },
        86_400,
      ),
    ).toBe(at("2025-05-30T22:00:00Z"));
  });

  it("looks back at most a day and a reading interval when no values came for longer", () => {
    // A meter that was switched off for a month.
    expect(
      start({
        checkedUntil: "2025-06-01T03:29:00Z",
        newestValueAt: "2025-05-01T00:00:00Z",
      }),
    ).toBe(at("2025-05-31T03:14:00Z"));
    expect(
      start(
        { checkedUntil: "2025-06-01T03:29:00Z", newestValueAt: null },
        86_400,
      ),
    ).toBe(at("2025-05-30T03:29:00Z"));
  });

  it("never starts before the time the user wants the values from", () => {
    expect(
      start({
        requestedFrom: "2025-06-01T00:00:00Z",
        checkedUntil: "2025-06-01T03:29:00Z",
        newestValueAt: null,
      }),
    ).toBe(at("2025-06-01T00:00:00Z"));
  });

  it("are 31 days long at most, and end now at the latest", () => {
    const now = Date.parse(NOW);

    expect(nextWindow(now - 40 * DAY, now)).toEqual({
      from: now - 40 * DAY,
      to: now - 9 * DAY,
      reachesNow: false,
    });
    expect(nextWindow(now - 10 * DAY, now)).toEqual({
      from: now - 10 * DAY,
      to: now,
      reachesNow: true,
    });
  });
});

describe("sending the values of a mapping", () => {
  it("sends meter readings as points, from the newest one up to now, and replaces those of the window", async () => {
    const requests = fakeEcorize();

    await sync();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe(
      "/api/v1/connector/mappings/6f0f7c1e-8a1d-4c55-9a3b-2f1e0d9c8b7a/values",
    );
    const [body] = bodies(requests);
    expect(body).toMatchObject({
      revision: 7,
      window: { from: "2025-05-31T12:00:00.000Z", to: NOW },
      status: "in_sync",
      temporalType: "point",
      clearWindow: { from: "inclusive", to: "inclusive" },
    });
    // From 12:00 to 03:30 the next day, both included.
    expect(body?.values).toHaveLength(12 * 4 + 14 + 1);
    expect(body?.values[0]).toEqual({
      time: "2025-05-31T12:00:00.000Z",
      value: expect.any(Number) as number,
    });
    expect(body?.values.at(-1)?.time).toBe("2025-06-01T03:30:00.000Z");
  });

  it("catches up from the time the user wants the values from, in windows of 31 days, four per cycle", async () => {
    const requests = fakeEcorize();

    await sync(firstSync);

    expect(
      bodies(requests).map(({ window, status, values }) => [
        window.from,
        window.to,
        status,
        values[0]?.time,
      ]),
    ).toEqual([
      [
        "2025-01-01T00:00:00.000Z",
        "2025-02-01T00:00:00.000Z",
        "catching_up",
        "2025-01-01T00:00:00.000Z",
      ],
      [
        "2025-02-01T00:00:00.000Z",
        "2025-03-04T00:00:00.000Z",
        "catching_up",
        "2025-02-01T00:00:00.000Z",
      ],
      [
        "2025-03-04T00:00:00.000Z",
        "2025-04-04T00:00:00.000Z",
        "catching_up",
        "2025-03-04T00:00:00.000Z",
      ],
      [
        "2025-04-04T00:00:00.000Z",
        "2025-05-05T00:00:00.000Z",
        "catching_up",
        "2025-04-04T00:00:00.000Z",
      ],
    ]);
  });

  it("sends every interval while catching up, also one that reaches past the end of a window", async () => {
    const requests = fakeEcorize();

    // Midnight in Germany in winter. In summer, a window ends at 23:00 UTC, an hour into a day of the gas meter.
    await sync({
      ...firstSync,
      deviceId: meterIds.gas,
      channelId: "WAERMEMENGE",
      temporalType: "interval",
      requestedFrom: "2025-01-31T23:00:00.000Z",
    });

    const days = bodies(requests).flatMap(({ values }) => values);
    expect(days.length).toBeGreaterThan(90);
    days.slice(1).forEach((day, index) => {
      expect(day.startTime).toBe(days[index]?.endTime);
    });
    expect(bodies(requests)[2]?.window.from).toBe("2025-04-03T22:00:00.000Z");
  });

  it("sends a window without values where the history has none", async () => {
    const requests = fakeEcorize();

    // The history starts on January 1, 2025.
    await sync({ ...firstSync, requestedFrom: "2024-11-01T00:00:00.000Z" });

    const [empty, first] = bodies(requests);
    expect(empty).toMatchObject({
      window: {
        from: "2024-11-01T00:00:00.000Z",
        to: "2024-12-02T00:00:00.000Z",
      },
      values: [],
      status: "catching_up",
    });
    expect(first?.window.from).toBe("2024-12-02T00:00:00.000Z");
  });

  it("sends intervals that replace those within the window", async () => {
    const requests = fakeEcorize();

    await sync({
      channelId: "1-0:1.29.0",
      temporalType: "interval",
      newestValueAt: "2025-06-01T03:00:00.000Z",
    });

    expect(requests[0]?.body).toEqual({
      revision: 7,
      window: { from: "2025-06-01T03:00:00.000Z", to: NOW },
      status: "in_sync",
      temporalType: "interval",
      values: [
        {
          startTime: "2025-06-01T03:00:00.000Z",
          endTime: "2025-06-01T03:15:00.000Z",
          value: expect.any(Number) as number,
        },
        {
          startTime: "2025-06-01T03:15:00.000Z",
          endTime: "2025-06-01T03:30:00.000Z",
          value: expect.any(Number) as number,
        },
      ],
      clearWindow: true,
    });
  });

  it("sends a channel that leaves its temporal type open as intervals, or as points at the end of each interval", async () => {
    const requests = fakeEcorize();
    const outdoorTemperature = {
      deviceId: meterIds.weather,
      channelId: "TA",
      newestValueAt: "2025-05-31T21:00:00.000Z",
    };

    await sync({ ...outdoorTemperature, temporalType: "interval" });
    await sync({ ...outdoorTemperature, temporalType: "point" });

    const [intervals, points] = bodies(requests);
    expect(intervals?.values[0]).toEqual({
      startTime: "2025-05-31T21:00:00.000Z",
      endTime: "2025-05-31T22:00:00.000Z",
      value: expect.any(Number) as number,
    });
    expect(points?.values[0]).toEqual({
      time: "2025-05-31T21:00:00.000Z",
      value: expect.any(Number) as number,
    });
    expect(points?.values[1]).toEqual({
      time: "2025-05-31T22:00:00.000Z",
      value: intervals?.values[0]?.value,
    });
  });

  it("sends the gas reading of midnight once it arrives at 06:00", async () => {
    const requests = fakeEcorize();
    // Midnight of May 31 in Germany. The reading of midnight of June 1 only arrives at 06:00.
    const gas = {
      deviceId: meterIds.gas,
      channelId: "7-0:3.0.0",
      newestValueAt: "2025-05-30T22:00:00.000Z",
    };

    await sync(gas);
    vi.setSystemTime(new Date("2025-06-01T04:01:00.000Z"));
    await sync(
      { ...gas, checkedUntil: NOW },
      simulatedDatabase("2025-06-01T04:01:00.000Z"),
    );

    const [before, after] = bodies(requests);
    expect(before?.values.map(({ time }) => time)).toEqual([
      "2025-05-30T22:00:00.000Z",
    ]);
    expect(after?.values.map(({ time }) => time)).toEqual([
      "2025-05-30T22:00:00.000Z",
      "2025-05-31T22:00:00.000Z",
    ]);
  });

  it("sends the gas energy of a day once it arrives, as calculated from the volume", async () => {
    const requests = fakeEcorize();

    vi.setSystemTime(new Date("2025-06-01T04:01:00.000Z"));
    await sync(
      {
        deviceId: meterIds.gas,
        channelId: "WAERMEMENGE",
        temporalType: "interval",
        checkedUntil: NOW,
        newestValueAt: "2025-05-30T22:00:00.000Z",
      },
      simulatedDatabase("2025-06-01T04:01:00.000Z"),
    );

    expect(bodies(requests)[0]?.values).toEqual([
      {
        startTime: "2025-05-30T22:00:00.000Z",
        endTime: "2025-05-31T22:00:00.000Z",
        value: expect.any(Number) as number,
      },
    ]);
  });

  it("sends nothing before the time the user wants the values from", async () => {
    const requests = fakeEcorize();

    await sync({ ...firstSync, requestedFrom: "2025-07-01T00:00:00.000Z" });

    expect(requests).toEqual([]);
  });

  it("reports an offline meter instead of sending values", async () => {
    const requests = fakeEcorize();

    await sync({ deviceId: meterIds.canteen });

    expect(requests).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/connector/mappings/6f0f7c1e-8a1d-4c55-9a3b-2f1e0d9c8b7a/errors",
        body: {
          revision: 7,
          status: "error_other",
          message:
            "Meter 1ESY1160093316 is offline: Das Funkmodul des Zählers antwortet nicht. Ein Servicetechniker ist beauftragt.",
        },
      }),
    ]);
  });

  it("reports a channel that the meter database doesn't have", async () => {
    const requests = fakeEcorize();

    await sync({ channelId: "1-0:2.8.0" });

    expect(requests[0]?.body).toEqual({
      revision: 7,
      status: "error_not_found",
      message:
        "The meter database has no register 1-0:2.8.0 on meter 1LGZ0071234561.",
    });
  });

  it("reports that the meter database can't be read", async () => {
    const requests = fakeEcorize();
    const broken = simulatedDatabase("2025-01-02T00:00:00Z");
    broken.exec("DROP TABLE readings");

    await sync({}, broken);

    expect(requests[0]?.body).toEqual({
      revision: 7,
      status: "error_other",
      message: "Reading the meter database failed: no such table: readings",
    });
  });

  it("stops when the mapping changed meanwhile", async () => {
    const requests = fakeEcorize(({ path }) =>
      path.endsWith("/values")
        ? { body: { ignored: true, ingested: 0, skipped: 0, removed: 0 } }
        : undefined,
    );

    await sync(firstSync);

    expect(requests).toHaveLength(1);
  });

  it.each([400, 409])(
    "reports values that ecorize refused with %i, and stops",
    async (status) => {
      const requests = fakeEcorize(({ path }) =>
        path.endsWith("/values")
          ? {
              status,
              body: {
                code: status === 400 ? "INVALID_REQUEST" : "CONFLICT",
                message: "The request is invalid.",
                issues: [
                  {
                    path: ["values", 3, "time"],
                    message: "Lies outside the window, which is cleared.",
                  },
                ],
              },
            }
          : undefined,
      );

      await sync(firstSync);

      expect(requests).toHaveLength(2);
      expect(requests[1]?.body).toEqual({
        revision: 7,
        status: "error_rejected",
        message: `POST /connector/mappings/6f0f7c1e-8a1d-4c55-9a3b-2f1e0d9c8b7a/values answered ${status.toString()}: The request is invalid. values.3.time: Lies outside the window, which is cleared.`,
      });
    },
  );

  it("forgets a mapping that is gone", async () => {
    const requests = fakeEcorize(({ path }) =>
      path.endsWith("/values")
        ? {
            status: 404,
            body: {
              code: "MAPPING_UNKNOWN",
              message: "The connector has no mapping with this id.",
            },
          }
        : undefined,
    );

    await sync(firstSync);

    expect(requests).toHaveLength(1);
  });
});

describe("sending the values of all mappings", () => {
  const twoMappings = [
    mapping({
      id: "00000000-0000-4000-8000-000000000002",
      checkedUntil: "2025-05-20T00:00:00.000Z",
    }),
    mapping({
      id: "00000000-0000-4000-8000-000000000001",
      checkedUntil: "2025-06-01T03:29:00.000Z",
    }),
  ];

  it("starts with the mappings that got furthest, and goes on when one fails", async () => {
    const requests = fakeEcorize(({ path }) =>
      path.includes("/00000000-0000-4000-8000-000000000001/")
        ? { status: 500, body: "Internal server error" }
        : undefined,
    );
    const { log, lines } = testLog();

    await syncMappings(ecorize, database, twoMappings, {
      deadline: Infinity,
      log,
    });

    expect(requests.map(({ path }) => path.split("/")[5])).toEqual([
      "00000000-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
    ]);
    expect(lines.join("\n")).toContain("answered 500");
  });

  it.each([401, 403, 429])(
    "stops the cycle when ecorize answers %i",
    async (status) => {
      const requests = fakeEcorize(() => ({
        status,
        body: { code: "UNAUTHORIZED", message: "Unauthorized" },
      }));

      await expect(
        syncMappings(ecorize, database, twoMappings, {
          deadline: Infinity,
          log: testLog().log,
        }),
      ).rejects.toThrow(`answered ${status.toString()}: Unauthorized`);
      expect(requests).toHaveLength(1);
    },
  );

  it("leaves the mappings for the next cycle when the next heartbeat is due", async () => {
    const requests = fakeEcorize();

    await syncMappings(ecorize, database, [mapping()], {
      deadline: Date.now(),
      log: testLog().log,
    });

    expect(requests).toEqual([]);
  });
});
