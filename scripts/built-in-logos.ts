/**
 * Fill missing logo.png files with Logo.dev outside CI. Remove a logo to
 * refresh it. Review the images before committing.
 *
 *   LOGO_DEV_SECRET_KEY=… vp run built-in-logos
 */
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

import {
  connectorEntries,
  connectorFolder,
  readCatalog,
} from "../apps/connect/build.ts";
import { logoDevLogo } from "../apps/connect/src/logo-dev.ts";
import { logoDomainOf } from "../apps/connect/src/logo-domain.ts";
import { maxBuiltInLogoBytes } from "../apps/connect/src/logo-type.ts";

parseArgs();
const logoFile = (entry: string) =>
  path.join(connectorFolder(entry), "logo.png");
const missing = connectorEntries().filter(
  (entry) => !existsSync(logoFile(entry))
);
const key = process.env.LOGO_DEV_SECRET_KEY ?? "";
if (missing.length > 0 && key === "") {
  throw new Error("Set LOGO_DEV_SECRET_KEY to prepare built-in logos");
}

const wanted = missing.length === 0 ? [] : await readCatalog(missing);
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
    entry,
    manifest: { name },
  } of connectors) {
    writeFileSync(logoFile(entry), logo.bytes, { flag: "wx" });
    console.info(`${name}/logo.png (${logo.bytes.length} bytes)`);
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
