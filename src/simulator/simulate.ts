// Plays the customer's meter system: creates the meter database and keeps adding values to it, until stopped with
// Ctrl+C. Run it with `node --run simulate`, and the connector next to it with `node --run start`.
import { createLog } from "../log.ts";
import { startSimulator } from "./simulator.ts";

const log = createLog({ part: "simulator" });
const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    log.info("Simulator stopping");
    controller.abort();
  });

try {
  startSimulator({
    path: process.env.DATABASE_PATH ?? "./meters.db",
    log,
    signal: controller.signal,
  });
} catch (error) {
  log.error("Simulator failed", { error: String(error) });
  process.exitCode = 1;
}
