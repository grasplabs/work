/**
 * The package builder's stand-in's Wrangler config for the e2e stack: its
 * own (apps/core/test/builder.wrangler.jsonc), sending each request to the
 * stack's builder (`builderPort`, a Node process playwright.config.ts
 * starts), written where core's dev script reads it
 * (`BUILDER_WRANGLER_CONFIG`), as a `--var` reaches core alone.
 *
 *   node e2e/builder-config.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parseJsonc } from "../scripts/jsonc.ts";
import { builderConfig, builderPort } from "./stack.ts";

const testDir = path.join(import.meta.dirname, "../apps/core/test");

if (import.meta.main) {
  // SAFETY: the stand-in's own config, an object.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const config = parseJsonc(
    readFileSync(path.join(testDir, "builder.wrangler.jsonc"), "utf-8")
  ) as Record<string, unknown> & { main: string };
  const written = {
    ...config,
    $schema: undefined,
    // Its path made absolute, as the copy lives elsewhere.
    main: path.join(testDir, config.main),
    vars: { BUILDER_URL: `http://127.0.0.1:${builderPort}` },
    // The stack's origin is HTTPS, and wrangler dev tells core so by the
    // config of whichever Worker's bundle is ready last
    // (e2e/connect-config.ts says how that went wrong once).
    dev: { upstream_protocol: "https" },
  };
  mkdirSync(path.dirname(builderConfig), { recursive: true });
  writeFileSync(builderConfig, `${JSON.stringify(written, null, 2)}\n`);
}
