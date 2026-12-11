// Starts the connector: `node --run start`. It reads the meter database that `node --run simulate` creates, and sends
// it to ecorize, until stopped with Ctrl+C.
import { runConnector } from "./connector.ts";
import { required, seconds } from "./environment.ts";
import { createLog } from "./log.ts";

const log = createLog();

// Stops cleanly: the request in flight is aborted, and the database closed.
const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    log.info("Connector stopping");
    controller.abort();
  });

await runConnector({
  ecorizeUrl: required("ECORIZE_URL"),
  apiKey: required("ECORIZE_API_KEY"),
  databasePath: process.env.DATABASE_PATH ?? "./meters.db",
  heartbeatIntervalSeconds: seconds("HEARTBEAT_INTERVAL_SECONDS", 60),
  signal: controller.signal,
  log,
});
