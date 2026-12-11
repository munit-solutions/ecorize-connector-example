// Helpers for the tests: a meter database written by the simulator, and a fake ecorize that records the requests.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { createLog } from "./log.ts";
import {
  EPOCH,
  openSimulatedDatabase,
  writeDueValues,
  writePlant,
} from "./simulator/simulator.ts";

/** A meter database in memory, with the values from `from` until `until`. */
export function simulatedDatabase(until: string, from = EPOCH) {
  const database = openSimulatedDatabase(":memory:");
  writePlant(database);
  writeDueValues(database, { from, now: Date.parse(until) / 1000 });
  return database;
}

/** A meter database in a file, for the connector to open. */
export function simulatedDatabaseFile(until: string) {
  const path = join(mkdtempSync(join(tmpdir(), "meters-")), "meters.db");
  const database = openSimulatedDatabase(path);
  writePlant(database);
  writeDueValues(database, { from: EPOCH, now: Date.parse(until) / 1000 });
  database.close();
  return path;
}

export interface RecordedRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
}

export interface FakeAnswer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** What ecorize answers by default: an empty heartbeat, and everything else accepted. */
export function defaultAnswer({ path }: RecordedRequest): FakeAnswer {
  if (path === "/api/v1/connector/heartbeat")
    return {
      body: { connectorId: "c", refreshInventory: false, mappings: [] },
    };
  if (
    path.startsWith("/api/v1/connector/inventory?") ||
    path === "/api/v1/connector/inventory"
  )
    return {
      body: {
        connectorId: "c",
        stored: true,
        groups: 0,
        devices: 0,
        channels: 0,
      },
    };
  if (path.endsWith("/values"))
    return { body: { ignored: false, ingested: 0, skipped: 0, removed: 0 } };
  // The error reports, which ecorize answers with 204 and no body.
  return { status: 204 };
}

/** Replaces `fetch` with a fake ecorize, and returns the requests it gets. */
export function fakeEcorize(
  answer: (
    request: RecordedRequest,
  ) => FakeAnswer | undefined | Promise<FakeAnswer | undefined> = () =>
    undefined,
) {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      // Like fetch, which doesn't send a request once its signal aborted.
      init?.signal?.throwIfAborted();
      const { pathname, search } = new URL(url);
      const request: RecordedRequest = {
        method: init?.method ?? "GET",
        path: pathname + search,
        authorization: new Headers(init?.headers).get("Authorization"),
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : undefined,
      };
      requests.push(request);
      const {
        status = 200,
        body,
        headers,
      } = (await answer(request)) ?? defaultAnswer(request);
      return new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", ...headers },
      });
    }),
  );
  return requests;
}

/** A log that keeps its lines instead of printing them. */
export function testLog() {
  const lines: string[] = [];
  return {
    log: createLog({}, (line) => {
      lines.push(line);
    }),
    lines,
  };
}
