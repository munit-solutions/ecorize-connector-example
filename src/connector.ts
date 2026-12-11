import { setTimeout as sleep } from "node:timers/promises";
import { EcorizeError, type Ecorize } from "./ecorize.ts";
import { describe } from "./errors.ts";
import { sendHeartbeat } from "./heartbeat.ts";
import { refreshInventory } from "./inventory.ts";
import type { Log } from "./log.ts";
import { openMeterDatabase } from "./meter-database.ts";
import { syncMappings } from "./values.ts";

// The connector's loop. It talks to ecorize only outbound, over HTTPS, with its API key: ecorize never connects to it.
// So it needs no open port and no configuration beyond where ecorize is, its API key and where its source system is;
// everything else, like which channels to send, is configured in ecorize and comes with the heartbeat.
//
// Every heartbeat interval, the connector runs a cycle:
//
// 1. It opens the meter database and sends a heartbeat that says whether that worked (heartbeat.ts).
// 2. When it just started, or the heartbeat asks for it, it reads the inventory and pushes it (inventory.ts).
// 3. For every mapping the heartbeat hands out, it sends the new values (values.ts).
//
// What fails is reported to ecorize, so the user sees it (errors.ts), and the loop keeps running. When ecorize can't be
// reached, the connector waits longer after each failed cycle.

export interface ConnectorOptions {
  /** Where ecorize's API is, like `https://api.ecorize.com`. */
  ecorizeUrl: string;
  /** The API key of the connector, which ecorize shows when the connector is created. */
  apiKey: string;
  /** The meter database. */
  databasePath: string;
  heartbeatIntervalSeconds: number;
  /** Stops the connector. */
  signal: AbortSignal;
  log: Log;
}

// The longest the connector waits after failures before it tries again.
const MAX_BACKOFF_SECONDS = 5 * 60;

/** Runs the connector until the signal aborts. Never throws: what fails is logged, and the next cycle tries again. */
export async function runConnector(options: ConnectorOptions) {
  const { heartbeatIntervalSeconds, signal, log } = options;
  const ecorize: Ecorize = {
    url: options.ecorizeUrl,
    apiKey: options.apiKey,
    signal,
  };
  log.info("Connector starting", {
    ecorize: options.ecorizeUrl,
    database: options.databasePath,
    heartbeatIntervalSeconds,
  });

  // The inventory is pushed once the connector starts, and then whenever ecorize asks for it.
  const state = { inventoryPushed: false };
  let failures = 0;
  while (!signal.aborted) {
    const nextHeartbeat = Date.now() + heartbeatIntervalSeconds * 1000;
    let retryAfterSeconds = 0;
    try {
      await runCycle(ecorize, options, state, nextHeartbeat);
      failures = 0;
    } catch (error) {
      if (ecorize.signal.aborted) break;
      failures += 1;
      log.error("Cycle failed", {
        failures,
        error: describe(error),
        hint: hint(error),
      });
      if (error instanceof EcorizeError)
        retryAfterSeconds = error.retryAfterSeconds ?? 0;
    }

    // After failures in a row, like while ecorize restarts, wait twice as long each time, and at least as long as
    // ecorize asks with a 429.
    const waitMs =
      failures === 0
        ? nextHeartbeat - Date.now()
        : Math.max(
            Math.min(
              heartbeatIntervalSeconds * 2 ** (failures - 1),
              MAX_BACKOFF_SECONDS,
            ),
            retryAfterSeconds,
          ) * 1000;
    try {
      await sleep(Math.max(0, waitMs), undefined, { signal });
    } catch {
      // The signal aborted: the connector stops.
    }
  }
  log.info("Connector stopped");
}

/** What to check when a cycle fails, for the errors that need a person. */
function hint(error: unknown) {
  if (!(error instanceof EcorizeError)) return undefined;
  if (error.status === 401)
    return "ecorize doesn't know the API key. Check ECORIZE_API_KEY, or rotate the connector's API key in ecorize.";
  if (error.status === 403)
    return "The API key doesn't belong to a connector. Use the API key ecorize showed when you created the connector.";
  return undefined;
}

async function runCycle(
  ecorize: Ecorize,
  { databasePath, heartbeatIntervalSeconds, log }: ConnectorOptions,
  state: { inventoryPushed: boolean },
  nextHeartbeat: number,
) {
  const { database, source } = openMeterDatabase(databasePath);
  try {
    const heartbeat = await sendHeartbeat(
      ecorize,
      heartbeatIntervalSeconds,
      source,
    );
    log.info("Heartbeat sent", {
      source: source.status,
      mappings: heartbeat.mappings.length,
      refreshInventory: heartbeat.refreshInventory,
    });
    if (source.status !== "ok")
      log.warn("Meter database can't be read", { message: source.message });

    // Once the connector started, as the meter database may have changed while it was stopped, and whenever ecorize asks.
    // Unasked, only once the meter database can be read: the heartbeat already told ecorize why it can't.
    if (heartbeat.refreshInventory || (!state.inventoryPushed && database))
      try {
        // Pushed or reported: either way, ecorize knows. Only when ecorize didn't answer, it's pushed again next cycle.
        await refreshInventory(ecorize, database, source, log);
        state.inventoryPushed = true;
      } catch (error) {
        if (ecorize.signal.aborted) throw error;
        // The values of the mappings don't depend on the inventory, so they're still sent.
        log.error("Pushing the inventory failed", { error: describe(error) });
      }

    // Without the database there are no values to send. The heartbeat told ecorize why; reporting every mapping as
    // failed as well would pause them all.
    if (database)
      await syncMappings(ecorize, database, heartbeat.mappings, {
        deadline: nextHeartbeat,
        log,
      });
  } finally {
    database?.close();
  }
}
