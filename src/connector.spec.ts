import { describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import { runConnector } from "./connector.ts";
import type { Mapping } from "./heartbeat.ts";
import { fakeEcorize, simulatedDatabaseFile, testLog } from "./test-helpers.ts";

const databasePath = simulatedDatabaseFile("2025-01-02T00:00:00Z");

const run = async (
  controller: AbortController,
  options: { databasePath?: string; heartbeatIntervalSeconds?: number } = {},
) => {
  const { log, lines } = testLog();
  await runConnector({
    ecorizeUrl: "https://example.com/",
    apiKey: "key",
    databasePath,
    heartbeatIntervalSeconds: 60,
    signal: controller.signal,
    log,
    ...options,
  });
  return lines;
};

const mapping: Mapping = {
  id: "6f0f7c1e-8a1d-4c55-9a3b-2f1e0d9c8b7a",
  deviceId: "1LGZ0071234561",
  channelId: "1-0:1.8.0",
  requestedFrom: "2025-01-01T00:00:00.000Z",
  checkedUntil: null,
  newestValueAt: null,
  lastSyncedAt: null,
  temporalType: "point",
  revision: 1,
};

describe("the connector", () => {
  it("sends a heartbeat, pushes the inventory, and sends the values of the mappings", async () => {
    const controller = new AbortController();
    const requests = fakeEcorize(({ path }) => {
      if (path === "/api/v1/connector/heartbeat")
        return {
          body: {
            connectorId: "c",
            refreshInventory: true,
            mappings: [mapping],
            // Fields the connector doesn't know are ignored.
            somethingNew: { since: "a later version of ecorize" },
          },
        };
      if (path.endsWith("/values")) controller.abort();
      return undefined;
    });

    await run(controller);

    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/connector/heartbeat",
      "PUT /api/v1/connector/inventory",
      "POST /api/v1/connector/mappings/6f0f7c1e-8a1d-4c55-9a3b-2f1e0d9c8b7a/values",
    ]);
    expect(requests[0]).toEqual({
      method: "POST",
      path: "/api/v1/connector/heartbeat",
      authorization: "Bearer key",
      body: {
        software: {
          name: "ecorize-connector-example",
          version: packageJson.version,
        },
        heartbeatIntervalSeconds: 60,
        source: {
          status: "ok",
          name: "Meter database",
          version: expect.stringMatching(/^SQLite 3\.\d+\.\d+$/) as string,
        },
      },
    });
  });

  it("tells in the heartbeat when the meter database can't be opened, and sends no values", async () => {
    const controller = new AbortController();
    const requests = fakeEcorize(({ path }) => {
      if (path === "/api/v1/connector/heartbeat")
        return {
          body: {
            connectorId: "c",
            refreshInventory: true,
            mappings: [mapping],
          },
        };
      controller.abort();
      return undefined;
    });

    await run(controller, { databasePath: "/nowhere/meters.db" });

    const message =
      "The meter database /nowhere/meters.db can't be opened: unable to open database file";
    expect(requests.map(({ path, body }) => [path, body])).toEqual([
      [
        "/api/v1/connector/heartbeat",
        expect.objectContaining({
          source: {
            status: "error_connection_failed",
            name: "Meter database",
            message,
          },
        }),
      ],
      [
        "/api/v1/connector/inventory/errors",
        { status: "error_connection_failed", message },
      ],
    ]);
  });

  it("pushes the inventory once it starts, and then only when ecorize asks for it", async () => {
    const controller = new AbortController();
    let heartbeats = 0;
    const requests = fakeEcorize(({ path }) => {
      if (path !== "/api/v1/connector/heartbeat") {
        if (heartbeats === 3) controller.abort();
        return undefined;
      }
      heartbeats += 1;
      return {
        body: {
          connectorId: "c",
          refreshInventory: heartbeats === 3,
          mappings: [],
        },
      };
    });

    await run(controller, { heartbeatIntervalSeconds: 1 });

    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/v1/connector/heartbeat",
      "PUT /api/v1/connector/inventory",
      "POST /api/v1/connector/heartbeat",
      "POST /api/v1/connector/heartbeat",
      "PUT /api/v1/connector/inventory",
    ]);
  });

  it("doesn't push the inventory unasked while the meter database can't be opened", async () => {
    const controller = new AbortController();
    const requests = fakeEcorize(() => {
      controller.abort();
      return undefined;
    });

    await run(controller, { databasePath: "/nowhere/meters.db" });

    expect(requests.map(({ path }) => path)).toEqual([
      "/api/v1/connector/heartbeat",
    ]);
  });

  it("tells what to check when ecorize doesn't know the API key", async () => {
    const controller = new AbortController();
    fakeEcorize(() => {
      setTimeout(() => {
        controller.abort();
      }, 20);
      return {
        status: 401,
        body: { code: "UNAUTHORIZED", message: "Unauthorized" },
      };
    });

    const lines = await run(controller);

    expect(lines.join("\n")).toContain(
      "hint=\"ecorize doesn't know the API key. Check ECORIZE_API_KEY, or rotate the connector's API key in ecorize.\"",
    );
  });

  it("keeps running when a cycle fails", async () => {
    const controller = new AbortController();
    fakeEcorize(() => {
      setTimeout(() => {
        controller.abort();
      }, 20);
      return { status: 503, body: "Service unavailable" };
    });

    const lines = await run(controller);

    expect(lines.join("\n")).toContain(
      'Cycle failed failures=1 error="POST /connector/heartbeat answered 503: Service unavailable"',
    );
    expect(lines.at(-1)).toContain("Connector stopped");
  });
});
