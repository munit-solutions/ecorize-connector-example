// Reads the settings of the connector from environment variables, which `node --run` also takes from a `.env` file.

/** The value of a variable that must be set. Exits with a message when it isn't. */
export function required(name: string) {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    console.error(`Set ${name}, like in .env.example.`);
    process.exit(1);
  }
  return value;
}

/** A number of seconds, or `fallback` when the variable isn't set. Exits with a message when it isn't a number. */
export function seconds(name: string, fallback: number) {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    console.error(`${name} must be a whole number of seconds, like 60.`);
    process.exit(1);
  }
  return parsed;
}
