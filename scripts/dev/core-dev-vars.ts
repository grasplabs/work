/**
 * What `vp run dev` (scripts/dev/dev.ts) gives core from its `.dev.vars`
 * beyond what wrangler loads. Wrangler loads from it only the secrets
 * core's config requires, and the admin call secret isn't one: a core on
 * its own premises has none (apps/core/wrangler.jsonc). The seeds sign
 * their admin commands with it (scripts/seed/admin-command.ts), so a core
 * without it refuses every one. Given as a `--var`, as the e2e stack
 * gives it (playwright.config.ts).
 */
import path from "node:path";
import { parseEnv } from "node:util";

/** Core's local secrets. */
export const coreDevVarsPath = path.resolve(
  import.meta.dirname,
  "../../apps/core/.dev.vars"
);

const leadingBom = /^﻿/u;

/** The admin call secret `devVars` (the text of core's `.dev.vars`) sets; undefined when it sets none. */
export const devAdminCallSecret = (devVars: string): string | undefined => {
  const value = parseEnv(devVars.replace(leadingBom, "")).ADMIN_CALL_SECRET;
  return value === undefined || value === "" ? undefined : value;
};

/** The `--var`s that give core what `devVars` sets and wrangler doesn't load. */
export const coreDevVarArgs = (devVars: string): string[] => {
  const secret = devAdminCallSecret(devVars);
  return secret === undefined ? [] : ["--var", `ADMIN_CALL_SECRET:${secret}`];
};
