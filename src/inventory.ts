import type { DatabaseSync } from "node:sqlite";
import { callEcorize, EcorizeError, type Ecorize } from "./ecorize.ts";
import { describe, reportInventoryError } from "./errors.ts";
import type { Source } from "./heartbeat.ts";
import type { Log } from "./log.ts";
import { queryRows } from "./meter-database.ts";

// Step 2 of the protocol: the inventory, `PUT /connector/inventory`. It tells ecorize everything the source system
// offers, so a user can pick the channels to import. Push it when the connector starts and when the heartbeat asks for
// it with `refreshInventory`. A connector whose source system changes, like when a meter is added, can also push it
// when it changed.
//
// The inventory is flat lists that refer to each other by id:
//
// - groups: the connector's own levels above devices, nested up to 32 levels deep, like sites and buildings. Here: the
//   locations of the meter database.
// - devices: what the connector reads, like a meter, in a group or at the top level. Here: the meters.
// - channels: the series of values a device offers. Importing one creates a data source in ecorize. Here: the
//   registers.
//
// The ids are the source system's own keys, which never change: the mappings in ecorize refer to a channel by the ids
// of its device and itself, so a channel whose id changed is a different channel. ecorize never parses an id, so any
// string of 1 to 512 characters works. Never use the position in a list, or a key that a new import of the source
// system renumbers.
//
// A `schema` declares the kinds of groups and the attributes of devices and channels once, with labels in each
// language. ecorize shows the attributes as columns of the inventory, so a user can tell the channels apart.

type Label = Record<string, string>;
type AttributeValue = string | number | boolean | null;

interface AttributeDefinition {
  key: string;
  label: Label;
  type: "string" | "number" | "boolean" | "date" | "datetime" | "duration";
  /** The unit of a number attribute. */
  unit?: string;
}

export interface Inventory {
  schema: {
    groupKinds: Record<string, { label: Label }>;
    deviceAttributes: AttributeDefinition[];
    channelAttributes: AttributeDefinition[];
  };
  groups: {
    id: string;
    parentId: string | null;
    kind?: string;
    name: string;
  }[];
  devices: {
    id: string;
    groupId: string | null;
    name: string;
    attributes: Record<string, AttributeValue>;
  }[];
  channels: {
    deviceId: string;
    id: string;
    name: string;
    unit?: string;
    temporalType?: "point" | "interval";
    cadenceSeconds: number;
    dataOrigin?: "measured" | "estimated" | "calculated";
    attributes: Record<string, AttributeValue>;
  }[];
}

const schema: Inventory["schema"] = {
  // The kinds of locations in the meter database. A group refers to its kind by this key.
  groupKinds: {
    site: { label: { en: "Site", de: "Standort" } },
    building: { label: { en: "Building", de: "Gebäude" } },
    distribution_board: {
      label: { en: "Distribution board", de: "Unterverteilung" },
    },
  },
  deviceAttributes: [
    { key: "medium", label: { en: "Medium", de: "Medium" }, type: "string" },
    {
      key: "manufacturer",
      label: { en: "Manufacturer", de: "Hersteller" },
      type: "string",
    },
    {
      key: "serialNumber",
      label: { en: "Serial number", de: "Seriennummer" },
      type: "string",
    },
    {
      key: "ctRatio",
      label: { en: "CT ratio", de: "Wandlerfaktor" },
      type: "number",
    },
    {
      key: "ratedCurrent",
      label: { en: "Rated current", de: "Nennstrom" },
      type: "number",
      unit: "A",
    },
    {
      key: "calibrated",
      label: { en: "Calibrated", de: "Geeicht" },
      type: "boolean",
    },
    {
      // An ISO 8601 date: the same day wherever it is shown.
      key: "calibrationDue",
      label: { en: "Calibration due", de: "Eichfrist bis" },
      type: "date",
    },
    {
      // An ISO 8601 timestamp with an offset.
      key: "installedAt",
      label: { en: "Installed", de: "Eingebaut" },
      type: "datetime",
    },
    {
      // A number of seconds.
      key: "readingInterval",
      label: { en: "Reading interval", de: "Ableseintervall" },
      type: "duration",
    },
  ],
  channelAttributes: [
    {
      key: "obisCode",
      label: { en: "OBIS code", de: "OBIS-Kennzahl" },
      type: "string",
    },
  ],
};

// The rows of the meter database.
interface LocationRow {
  id: string;
  parent_id: string | null;
  name: string;
  kind: string | null;
}

interface MeterRow {
  id: string;
  location_id: string | null;
  name: string;
  medium: string | null;
  manufacturer: string | null;
  serial_number: string | null;
  ct_ratio: number | null;
  rated_current: number | null;
  calibrated: number;
  calibration_due: string | null;
  installed_at: string | null;
  reading_interval: number;
}

interface RegisterRow {
  meter_id: string;
  id: string;
  name: string;
  unit: string | null;
  kind: "cumulative" | "per_period" | "average";
  origin: "measured" | "estimated" | "calculated" | null;
  obis_code: string | null;
  reading_interval: number;
}

/** Reads the inventory from the meter database. */
export function readInventory(database: DatabaseSync): Inventory {
  const locations = queryRows<LocationRow>(
    database,
    "SELECT id, parent_id, name, kind FROM locations ORDER BY id",
  );
  const meters = queryRows<MeterRow>(
    database,
    `SELECT id, location_id, name, medium, manufacturer, serial_number, ct_ratio, rated_current, calibrated,
       calibration_due, installed_at, reading_interval
     FROM meters ORDER BY id`,
  );
  const registers = queryRows<RegisterRow>(
    database,
    `SELECT registers.meter_id, registers.id, registers.name, registers.unit, registers.kind, registers.origin,
       registers.obis_code, meters.reading_interval
     FROM registers JOIN meters ON meters.id = registers.meter_id
     ORDER BY registers.meter_id, registers.id`,
  );

  return {
    schema,
    groups: locations.map((location) => ({
      id: location.id,
      // null at the top level.
      parentId: location.parent_id,
      // A group doesn't need a kind, like the room of the compressors.
      ...(location.kind !== null && { kind: location.kind }),
      name: location.name,
    })),
    devices: meters.map((meter) => ({
      id: meter.id,
      // null at the top level, like the portable logger, which has no location.
      groupId: meter.location_id,
      name: meter.name,
      // null where the database doesn't know the value.
      attributes: {
        medium: meter.medium,
        manufacturer: meter.manufacturer,
        serialNumber: meter.serial_number,
        ctRatio: meter.ct_ratio,
        ratedCurrent: meter.rated_current,
        calibrated: meter.calibrated === 1,
        calibrationDue: meter.calibration_due,
        installedAt: meter.installed_at,
        readingInterval: meter.reading_interval,
      },
    })),
    channels: registers.map((register) => ({
      deviceId: register.meter_id,
      // Unique within its device: the OBIS code, or the register's own code.
      id: register.id,
      name: register.name,
      // The data source of the channel gets the company's unit of exactly this name. A channel without a unit, like a
      // power factor, leaves it out.
      ...(register.unit !== null && { unit: register.unit }),
      ...temporalType(register.kind),
      // How often new values arrive in the meter database: every reading interval of the meter. ecorize expects new
      // values at this pace, and tells the user when they're overdue.
      cadenceSeconds: register.reading_interval,
      // How the values came about. Most are read from the meters; the meter system estimates what the outdoor lighting
      // uses, and calculates the energy of the heating gas from its volume. It doesn't know how the production terminal
      // got its counts, so that channel leaves it out, and the user chooses when importing it.
      ...(register.origin !== null && { dataOrigin: register.origin }),
      attributes: { obisCode: register.obis_code },
    })),
  };
}

/**
 * Whether the values of a channel are points or intervals. A channel fixes it when it can tell: meter readings are
 * points, and what a period used is an interval. An average can be either, the average over its period or the value at
 * its end, so the channel leaves it out and the user chooses when mapping it. The heartbeat then hands out the mapping
 * with what the user chose, and values.ts sends the values in that shape.
 */
function temporalType(kind: RegisterRow["kind"]) {
  switch (kind) {
    case "cumulative":
      return { temporalType: "point" as const };
    case "per_period":
      return { temporalType: "interval" as const };
    case "average":
      return {};
  }
}

/**
 * Reads the inventory and pushes it, or reports why that failed. Either way, ecorize stops asking for it, until a user
 * asks again. Returns whether ecorize stored it.
 */
export async function refreshInventory(
  ecorize: Ecorize,
  database: DatabaseSync | undefined,
  source: Source,
  log: Log,
) {
  if (!database || source.status !== "ok") {
    await reportInventoryError(
      ecorize,
      source.status === "ok" ? "error_other" : source.status,
      source.message ?? "The meter database can't be read.",
    );
    log.warn("Inventory can't be read, reported it", {
      message: source.message,
    });
    return false;
  }

  let inventory: Inventory;
  try {
    // The whole inventory or nothing: ecorize replaces the inventory with the one pushed, so a partial one would make
    // the channels it leaves out disappear from the inventory.
    inventory = readInventory(database);
  } catch (error) {
    await reportInventoryError(
      ecorize,
      "error_other",
      `The inventory can't be read from the meter database: ${describe(error)}`,
    );
    log.error("Inventory can't be read, reported it", {
      error: describe(error),
    });
    return false;
  }

  try {
    const pushed = await pushInventory(ecorize, inventory);
    log.info("Inventory pushed", {
      groups: pushed.groups,
      devices: pushed.devices,
      channels: pushed.channels,
    });
    return true;
  } catch (error) {
    // ecorize checks the whole inventory and answers 400 with every problem in it, each with where it is. Pushing the
    // same inventory again would be refused again, so the user should see why.
    if (!(error instanceof EcorizeError && error.status === 400)) throw error;
    await reportInventoryError(
      ecorize,
      "error_other",
      `ecorize refused the inventory: ${describe(error)}`,
    );
    log.error("ecorize refused the inventory, reported it", {
      error: describe(error),
    });
    return false;
  }
}

/** What ecorize answers to an inventory: whether it stored it, and how many groups, devices and channels it has. */
export interface InventoryAnswer {
  connectorId: string;
  /** False for a dry run, which stores nothing. */
  stored: boolean;
  groups: number;
  devices: number;
  channels: number;
}

/**
 * Replaces the connector's inventory in ecorize. Mappings of channels that are no longer in it are kept. With `dryRun`,
 * ecorize only checks the inventory, exactly like it checks one it stores, and changes nothing: for while you build a
 * connector.
 */
export async function pushInventory(
  ecorize: Ecorize,
  inventory: Inventory,
  { dryRun = false }: { dryRun?: boolean } = {},
) {
  return await callEcorize<InventoryAnswer>(
    ecorize,
    "PUT",
    dryRun ? "/connector/inventory?dryRun=true" : "/connector/inventory",
    inventory,
  );
}
