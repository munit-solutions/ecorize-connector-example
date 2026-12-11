import packageJson from "../package.json" with { type: "json" };
import { callEcorize, type Ecorize } from "./ecorize.ts";

// Step 1 of the protocol: the heartbeat, `POST /connector/heartbeat`. The connector sends it every heartbeat interval.
// It proves that the connector is alive, and tells whether it reaches its source system, the meter database. ecorize
// answers what to do: which mappings to send values for, and whether to push the inventory.

/** Whether the connector reaches its source system, for the heartbeat. */
export interface Source {
  status:
    | "ok"
    | "error_connection_failed"
    | "error_auth_failed"
    | "error_other";
  /** What went wrong, in the connector's own words. ecorize shows it to the user as it is. */
  message?: string;
  /** The name and version of the source system, shown to the user. */
  name?: string;
  version?: string;
}

/**
 * A mapping: a channel of the inventory that a user imports into a data source in ecorize. The connector reads its
 * values and sends them. All times are ISO 8601 timestamps.
 */
export interface Mapping {
  id: string;
  /** The ids of the device and channel in the inventory, as the connector gave them. */
  deviceId: string;
  channelId: string;
  /** Where the user wants the values from. */
  requestedFrom: string;
  /** The end of the latest window the connector sent, or null before the first. */
  checkedUntil: string | null;
  /** The end of the newest value the connector sent: the time of a point, or the end of an interval. */
  newestValueAt: string | null;
  /** When the connector last sent a window that reached `checkedUntil`. */
  lastSyncedAt: string | null;
  /** Whether to send points or intervals: the channel's own temporal type, or what the user chose. */
  temporalType: "point" | "interval";
  /** Goes up when a user changes the mapping. Sent back with its values and errors. */
  revision: number;
}

export interface HeartbeatAnswer {
  connectorId: string;
  /** Whether ecorize asks for the inventory. */
  refreshInventory: boolean;
  /** The mappings to send values for. Mappings that failed three times in a row are left out. */
  mappings: Mapping[];
}

export async function sendHeartbeat(
  ecorize: Ecorize,
  heartbeatIntervalSeconds: number,
  source: Source,
) {
  return await callEcorize<HeartbeatAnswer>(
    ecorize,
    "POST",
    "/connector/heartbeat",
    {
      // The name of the connector's software stays the same across its versions; the version tells them apart.
      software: { name: packageJson.name, version: packageJson.version },
      // ecorize considers the connector offline after it missed 20 heartbeats in a row.
      heartbeatIntervalSeconds,
      source,
    },
  );
}
