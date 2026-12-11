import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["./src/**/*.spec.ts"],
    unstubGlobals: true,
    // node:sqlite warns that it is experimental, which it still is in Node 24.
    execArgv: ["--disable-warning=ExperimentalWarning"],
  },
});
