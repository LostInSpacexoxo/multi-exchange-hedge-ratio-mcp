import { execFileSync } from "node:child_process";
if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error(
    "Refusing public network tests. Set RUN_LIVE_TESTS=1 to opt in.",
  );
  process.exit(1);
}
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
execFileSync(process.execPath, ["--test", "test/transports.test.mjs"], {
  stdio: "inherit",
});
// No inherited exchange credentials in the public integration process.
execFileSync(process.execPath, ["scripts/public.mjs"], {
  env: { RUN_LIVE_TESTS: "1" },
  stdio: "inherit",
});
