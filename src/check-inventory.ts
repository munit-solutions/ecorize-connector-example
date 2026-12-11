// Lets ecorize check the inventory without storing it: `node --run check-inventory`. Use it while you build a
// connector: ecorize checks the inventory exactly like one it stores, and answers with every problem in it, each with
// where it is, or with how many groups, devices and channels it has. Nothing changes in ecorize.
import { EcorizeError } from "./ecorize.ts";
import { required } from "./environment.ts";
import { describe } from "./errors.ts";
import { pushInventory, readInventory } from "./inventory.ts";
import { openMeterDatabase } from "./meter-database.ts";

const { database, source } = openMeterDatabase(
  process.env.DATABASE_PATH ?? "./meters.db",
);
if (!database) {
  console.error(source.message);
  process.exit(1);
}

try {
  const answer = await pushInventory(
    {
      url: required("ECORIZE_URL"),
      apiKey: required("ECORIZE_API_KEY"),
      signal: AbortSignal.timeout(30_000),
    },
    readInventory(database),
    { dryRun: true },
  );
  console.log(
    `ecorize accepts the inventory: ${answer.groups.toString()} groups, ${answer.devices.toString()} devices, ${answer.channels.toString()} channels. Nothing was stored.`,
  );
} catch (error) {
  console.error(
    error instanceof EcorizeError && error.status === 400
      ? `ecorize refuses the inventory:\n${issueLines(error.body)}`
      : describe(error),
  );
  process.exitCode = 1;
} finally {
  database.close();
}

/** The problems of a 400 answer, one per line, like `- channels.3.unit: Too long.` */
function issueLines(body: unknown) {
  const issues =
    typeof body === "object" &&
    body !== null &&
    "issues" in body &&
    Array.isArray(body.issues)
      ? body.issues
      : [];
  return issues
    .map(
      (issue: { path: (string | number)[]; message: string }) =>
        `- ${issue.path.join(".")}: ${issue.message}`,
    )
    .join("\n");
}
