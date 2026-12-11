import { callEcorize, type Ecorize } from "./ecorize.ts";
import type { Mapping } from "./heartbeat.ts";

// Step 4 of the protocol: telling ecorize what went wrong, so the user sees it there. A connector runs where nobody
// reads its logs, so everything a user could fix goes to ecorize, with a message that says what is wrong. ecorize shows
// the message as it is, until the status changes.
//
// - When the source system can't be reached at all, the heartbeat says so (see heartbeat.ts). Don't report every
//   mapping as failed then: that would pause them all.
// - When the inventory can't be read, report it with `POST /connector/inventory/errors`.
// - When the values of one mapping can't be read or sent, report it with `POST /connector/mappings/{id}/errors`.
//   After three failures in a row, ecorize pauses the mapping: the heartbeat leaves it out until a user retries it.

/** Why a mapping failed. */
export type MappingErrorStatus =
  // The source system doesn't have the mapped channel (anymore).
  | "error_not_found"
  // ecorize refused the values, so sending them again won't help.
  | "error_rejected"
  // Anything else, like a meter that is offline.
  | "error_other";

/** Why reading the inventory failed. */
export type InventoryErrorStatus =
  | "error_connection_failed"
  | "error_auth_failed"
  | "error_other";

// The longest message ecorize takes, in characters.
const MAX_MESSAGE_LENGTH = 2000;

/** Reports that reading or sending the values of a mapping failed. */
export async function reportMappingError(
  ecorize: Ecorize,
  mapping: Mapping,
  status: MappingErrorStatus,
  message: string,
) {
  // The revision ties the error to the mapping as it was when the connector got it. When a user changed the mapping
  // since, ecorize ignores the error, as it may not apply anymore.
  await callEcorize(
    ecorize,
    "POST",
    `/connector/mappings/${encodeURIComponent(mapping.id)}/errors`,
    { revision: mapping.revision, status, message: shorten(message) },
  );
}

/** Reports that the inventory couldn't be read or pushed. */
export async function reportInventoryError(
  ecorize: Ecorize,
  status: InventoryErrorStatus,
  message: string,
) {
  // ecorize keeps the last inventory, shows the message with the connector, and stops asking for the inventory until a
  // user asks again.
  await callEcorize(ecorize, "POST", "/connector/inventory/errors", {
    status,
    message: shorten(message),
  });
}

/** The message of an error, with the messages of its causes. */
export function describe(error: unknown): string {
  const messages: string[] = [];
  for (
    let current: unknown = error;
    current instanceof Error;
    current = current.cause
  )
    messages.push(current.message);
  return messages.length > 0 ? messages.join(": ") : String(error);
}

const shorten = (message: string) =>
  message.length > MAX_MESSAGE_LENGTH
    ? `${message.slice(0, MAX_MESSAGE_LENGTH - 1)}…`
    : message;
