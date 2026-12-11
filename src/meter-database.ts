import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe } from "./errors.ts";
import type { Source } from "./heartbeat.ts";

// The connector's source system: the customer's meter database, a SQLite file. The connector opens it at the start of
// every cycle and closes it at the end, like a connection to any database, and only ever reads it.

// The name of the source system, which ecorize shows with the connector.
const SOURCE_NAME = "Meter database";

/**
 * Opens the meter database, and tells for the heartbeat whether that worked: the `database` is only there when the
 * source is `ok`.
 */
export function openMeterDatabase(path: string): {
  database?: DatabaseSync;
  source: Source;
} {
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  } catch (error) {
    return {
      source: {
        status: "error_connection_failed",
        name: SOURCE_NAME,
        message: `The meter database ${path} can't be opened: ${describe(error)}`,
      },
    };
  }

  try {
    // Reading a table proves it is the meter database, and not just any file.
    const [row] = queryRows<{ version: string }>(
      database,
      "SELECT sqlite_version() AS version, count(*) AS meters FROM meters",
    );
    return {
      database,
      source: {
        status: "ok",
        name: SOURCE_NAME,
        ...(row && { version: `SQLite ${row.version}` }),
      },
    };
  } catch (error) {
    database.close();
    return {
      source: {
        status: "error_other",
        name: SOURCE_NAME,
        message: `${path} isn't a meter database: ${describe(error)}`,
      },
    };
  }
}

/** Runs a query and returns its rows, typed as the columns it selects. */
export const queryRows = <Row>(
  database: DatabaseSync,
  sql: string,
  ...parameters: SQLInputValue[]
) =>
  // The query selects the columns of `Row`, which SQLite can't tell TypeScript.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  database.prepare(sql).all(...parameters) as Row[];
