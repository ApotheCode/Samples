// @provenance new
//
// Prints one summary line for the npm workspaces in catalog.json, naming every
// workspace whose platform declaration excludes this host:
//
//   VERIFY-SUMMARY: 4 packages; SKIPPED: none
//   VERIFY-SUMMARY: 5 packages; SKIPPED: 08-example (platform not available (needs windows-x64))
//
// A workspace declares its platforms in its own package.json under
// "apothecode": { "platforms": [...] } (see scripts/lib/catalog.mjs and
// docs/VERIFICATION.md); without the key it runs on any platform. The root
// scripts run through scripts/npm-workspaces.mjs, which does not run a skipped
// workspace's scripts. The skip is reported here so that `npm run verify`
// never reads as a full pass on a host that could not run it; verify-all records it as SKIPPED and
// its verdict as INCOMPLETE. An invalid declaration fails (exit 1).
//
// Usage: node scripts/verify-summary.mjs [--root <dir>]

import { join, resolve } from "node:path";
import { platform, arch } from "node:os";
import { fileURLToPath } from "node:url";
import { loadCatalog, npmPackagePlatforms, hostPlatforms, platformSkipReason } from "./lib/catalog.mjs";

const args = process.argv.slice(2);
let rootArg;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--root" && args[i + 1] && !args[i + 1].startsWith("--") && rootArg === undefined) rootArg = args[++i];
  else {
    console.error(`verify-summary: unexpected argument ${args[i]} (usage: [--root <dir>])`);
    process.exit(2);
  }
}
const root = rootArg ? resolve(rootArg) : join(fileURLToPath(new URL(".", import.meta.url)), "..");
const host = hostPlatforms({ platform: platform(), arch: arch() });
const npmEntries = loadCatalog(root).filter((e) => e.kind === "npm");
const errors = [];
const skipped = [];
for (const e of npmEntries) {
  const { platforms, errors: errs } = npmPackagePlatforms(root, e);
  errors.push(...errs);
  const reason = platformSkipReason(platforms, host);
  if (reason) skipped.push(`${e.id} (${reason})`);
}
for (const e of errors) console.log(`  ERROR ${e}`);
console.log(`VERIFY-SUMMARY: ${npmEntries.length} packages; SKIPPED: ${skipped.length ? skipped.join("; ") : "none"}`);
process.exit(errors.length ? 1 : 0);
