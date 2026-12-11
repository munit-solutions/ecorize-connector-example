// Log lines on stdout, one per event, like
// `2026-06-09T12:00:00.000Z info Heartbeat sent mappings=3 refreshInventory=false`.

export type LogFields = Record<
  string,
  string | number | boolean | null | undefined
>;

export interface Log {
  info: (message: string, fields?: LogFields) => void;
  warn: (message: string, fields?: LogFields) => void;
  error: (message: string, fields?: LogFields) => void;
  /** A log that adds these fields to every line, like the id of a connector. */
  with: (fields: LogFields) => Log;
}

export function createLog(
  context: LogFields = {},
  write: (line: string) => void = (line) => {
    process.stdout.write(`${line}\n`);
  },
): Log {
  const line =
    (level: string) =>
    (message: string, fields: LogFields = {}) => {
      const pairs = Object.entries({ ...context, ...fields })
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${key}=${formatValue(value)}`);
      write([new Date().toISOString(), level, message, ...pairs].join(" "));
    };
  return {
    info: line("info"),
    warn: line("warn"),
    error: line("error"),
    with: (fields) => createLog({ ...context, ...fields }, write),
  };
}

// Quotes a value that has spaces, so a line can still be split into its fields.
const formatValue = (value: LogFields[string]) =>
  typeof value === "string" && !/[\s"=]/.test(value)
    ? value
    : JSON.stringify(value);
