/**
 * Fetch built-in logos outside CI with LOGO_DEV_SECRET_KEY. With no arguments
 * fill gaps. Pass IDs to refresh them, or --all for every automatic logo.
 * Review the images before committing. A connector's logo.png wins.
 *
 *   node scripts/built-in-logos.ts [--all | <id>...]
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

import { connectorEntries, readCatalog } from "../apps/connect/build.ts";
import { logoDevLogo } from "../apps/connect/src/logo-dev.ts";
import { logoDomainOf } from "../apps/connect/src/logo-domain.ts";
import { maxBuiltInLogoBytes } from "../apps/web/src/connections/built-in-logo-size.ts";

const root = path.resolve(import.meta.dirname, "..");
const folder = path.join(root, "apps/web/src/connections/built-in-logos");
// These marks already ship as drawing data in the web app.
const drawn = new Set([
  "google-workspace",
  "microsoft-365",
  "attio",
  "blitz",
  "canva",
  "hubspot",
  "lemlist",
  "linear",
  "notion",
  "sentry",
]);
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { all: { type: "boolean", default: false } },
});
if (values.all && positionals.length > 0) {
  throw new Error("Specify --all or connector IDs, not both");
}
const entries = await readCatalog(connectorEntries());
const ids = new Set(entries.map(({ manifest }) => manifest.name));
for (const id of positionals) {
  if (!ids.has(id)) {
    throw new Error(`Unknown built-in connector: ${id}`);
  }
}

mkdirSync(folder, { recursive: true });
const wanted = entries.filter(
  ({ manifest: { name } }) =>
    !drawn.has(name) &&
    !existsSync(path.join(root, "packages/connectors", name, "logo.png")) &&
    (values.all ||
      (positionals.length === 0
        ? !existsSync(path.join(folder, `${name}.png`))
        : positionals.includes(name)))
);

const key = process.env.LOGO_DEV_SECRET_KEY ?? "";
if (wanted.length > 0 && key === "") {
  throw new Error("Set LOGO_DEV_SECRET_KEY to prepare built-in logos");
}

const domains = Map.groupBy(
  wanted,
  ({ domain, manifest: { mcp } }) => domain ?? (mcp && logoDomainOf(mcp))
);

const save = async ([domain, connectors]: [
  string | undefined,
  typeof wanted,
]) => {
  const logo = domain === undefined ? null : await logoDevLogo(key, domain);
  if (
    logo?.contentType !== "image/png" ||
    logo.bytes.byteLength > maxBuiltInLogoBytes
  ) {
    console.warn(
      "No usable logo for",
      connectors.map(({ manifest }) => manifest.name).join(", ")
    );
    return;
  }
  for (const {
    manifest: { name },
  } of connectors) {
    const file = `${name}.png`;
    writeFileSync(path.join(folder, file), logo.bytes);
    console.info(`${name}: ${file} (${logo.bytes.length} bytes)`);
  }
};

// Stay below 100 API calls per minute and five concurrent requests.
const batchSize = 4;
const lookups = [...domains];
for (let at = 0; at < lookups.length; at += batchSize) {
  const start = Date.now();
  // oxlint-disable-next-line no-await-in-loop -- limit requests to Logo.dev
  const results = await Promise.allSettled(
    lookups.slice(at, at + batchSize).map(save)
  );
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      console.error(lookups[at + index]?.[0], result.reason);
      process.exitCode = 1;
    }
  }
  if (at + batchSize < lookups.length) {
    // oxlint-disable-next-line no-await-in-loop -- pace each batch
    await wait(Math.max(0, 2500 - (Date.now() - start)));
  }
}
