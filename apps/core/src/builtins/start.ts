import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { CatalogContractDefinition } from "@grasp-os/shared/workflow-resources";

import blueprintsDigest from "#blueprints-digest";

import coreMigrations from "../db/core/migrations/meta/_journal.json" with { type: "json" };
import { inJurisdiction } from "../platform/durable-objects.ts";
import type { Builtins } from "./builtins.ts";
import { releaseContracts } from "./release-contracts.ts";
import { shippedSkills } from "./shipped-skills.ts";
import type { ShippedSkill } from "./shipped-skills.ts";

// What each copy of core starts with its first request: the install of
// this release's built-ins, by the `Builtins` object (builtins.ts), once
// per isolate. Apart from the object's code, which imports all it
// installs, so a request starts it without loading any of that.

/**
 * What a release's fingerprint is made of: its blueprints by their digest
 * (src/builtins/digest.ts), its general catalog contracts, and its skills.
 */
export interface ReleaseFingerprint {
  blueprintsDigest: string;
  contracts: readonly CatalogContractDefinition[];
  /** Grasp's own skills, each by its name (shipped-skills.ts). */
  skills: readonly ShippedSkill[];
}

/**
 * This release's fingerprint, without its blueprints: the build works out
 * their digest, so an isolate checks the install without loading them.
 */
export const thisRelease: ReleaseFingerprint = {
  blueprintsDigest,
  contracts: releaseContracts,
  skills: shippedSkills,
};

/**
 * The core database's latest migration: part of the fingerprint, so a
 * release that changes its schema installs again, as what the install
 * writes may have moved or been cleared (a migration can't reach the
 * fingerprint, which lives in the singleton's storage).
 */
const coreSchema = coreMigrations.entries.at(-1)?.tag ?? null;

/** The fingerprint of what installing `of` writes. */
export const fingerprintOf = async (of: ReleaseFingerprint): Promise<string> =>
  await sha256Hex(
    canonicalJson({
      schema: coreSchema,
      blueprints: of.blueprintsDigest,
      contracts: of.contracts,
      skills: of.skills.map(({ name, text }) => ({ name, text })),
    })
  );

/** The one `Builtins` object. */
export const builtins = (
  env: Pick<Env, "BUILTINS" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectStub<Builtins> =>
  inJurisdiction(env, env.BUILTINS).getByName("builtins");

/**
 * How long an isolate waits after a partial or failed install before a
 * request starts another: a built-in that fails every time is tried once
 * a minute per isolate, not on every request.
 */
export const builtinsRetryMs = 60_000;

/**
 * An isolate's installer of release `of`'s built-ins: it starts installing
 * them in the background, once per isolate. After a partial or failed
 * install, or one of another release than `of`, the first request
 * `builtinsRetryMs` later starts another; the singleton makes that one
 * comparison once everything is in. Core has one, `installBuiltinsOnce`;
 * tests make others, each for an isolate of their own.
 */
export const builtinsInstaller = (of: ReleaseFingerprint = thisRelease) => {
  // `started` while an install is under way or `of` is in, and when the
  // next may start after one that wasn't.
  const isolate = { started: false, retryAt: 0 };
  return (env: Env, ctx: Pick<ExecutionContext, "waitUntil">): void => {
    if (isolate.started || Date.now() < isolate.retryAt) {
      return;
    }
    isolate.started = true;
    const install = async (): Promise<void> => {
      let complete = false;
      try {
        const expected = await fingerprintOf(of);
        complete = await builtins(env).ensureInstalled(expected);
      } catch (error) {
        log.error("builtins.install_failed", errorFields(error));
      }
      isolate.started = complete;
      if (!complete) {
        isolate.retryAt = Date.now() + builtinsRetryMs;
      }
    };
    ctx.waitUntil(install());
  };
};

/** This isolate's installer, which the first request core serves starts. */
export const installBuiltinsOnce = builtinsInstaller();
