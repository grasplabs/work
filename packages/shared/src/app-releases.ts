import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { releaseArtifacts } from "./packages.ts";

// A sealed release of an App (spec 16): the immutable manifest that pins
// everything one version runs with, and the content-addressed artifacts it
// names. Core seals it once per version (apps/core/src/app-releases.ts) and
// every invocation runs from it, never from source again: a source edit
// makes a new version and a new manifest, never a change to a sealed one.
//
// The manifest grants nothing. Its store bindings are routing, its
// resource bindings identify contracts, and whether anyone may use any of
// it is decided against current grants on every call. Its trust is never
// a field its source can set: a sealed manifest always says `unreviewed`,
// and approval or revocation is the host's own record of its hash.

/**
 * The format of `ReleaseManifest`, of the check evidence it names and of
 * the contracts it seals (runtime's `contractsFormatVersion`, which
 * changes with it: 11 since those seal the workflow each binding names,
 * not a version it pinned; 12 since the files of an App's packages are
 * artifacts of their own, by address, which its modules import, never
 * code inside them). A release sealed in another format is
 * refused as such (`version.outdated`), sealing it again
 * included, since its manifest is stored for good: a new version
 * replaces it, and none is read as this.
 */
export const releaseFormatVersion = 12;

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);

/** One artifact of a release: its path, and its bytes by their hash. */
export const releaseArtifactSchema = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(512)
    // Flat module names, `@` included (the SDK's, `sdk/@grasp-os~sdk.js`);
    // no segment can step out of its folder.
    .regex(/^[\w.~@-]+(?:\/[\w.~@-]+)*$/u)
    .refine((path) => !path.split("/").some((part) => /^\.+$/u.test(part)), {
      message: "A path segment can't be dots alone",
    }),
  sha256: sha256Schema,
  bytes: z
    .int()
    .min(0)
    .max(64 * 1024 * 1024),
});

/** A store a release reads and writes, as the host bound it. */
export const dataStoreBindingSchema = z.strictObject({
  alias: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u),
  storeId: z.string().min(1).max(128),
  schemaVersion: z.int().min(1),
  schemaHash: sha256Schema,
  functionManifestHash: sha256Schema,
});

/** A resource a release calls, as an approved binding identifies it. */
export const resourceBindingSchema = z.strictObject({
  alias: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u),
  resourceId: z.string().min(1).max(128),
  resourceVersion: z.int().min(1),
  contractId: z.string().min(1).max(256),
  fingerprint: sha256Schema,
});

/** Why a migration's fixture failed as the host ran it (see below). */
export const migrationFixtureReasons = [
  "invalid_input",
  "threw",
  "invalid_output",
  "too_large",
  "invalid_answer",
  "unexpected_output",
] as const;

/**
 * What the host found running one of a release's explicit migrations on
 * its fixtures as it sealed the release (spec 17.2): the release's own
 * code, in the sandbox, every output validated against the target table
 * and compared with what the fixture expects. The host's own record,
 * sealed into the manifest, so its hash binds it to the source tree, the
 * schemas and the release; nothing App code answers is taken for it. A
 * failure names the fixture (by its index in the migration's `fixtures`,
 * or null when none is to blame) and why; fixtures are the App's own
 * data, never real records. Only a migration whose fixtures all passed
 * runs on records or is made current (apps/core/src/migration-run.ts).
 */
export const migrationEvidenceSchema = z
  .strictObject({
    migration: z.string().min(1).max(64),
    table: z.string().min(1).max(64),
    fromSchema: sha256Schema,
    toSchema: sha256Schema,
    /** SHA-256 of the canonical JSON of its fixtures, as the App declares them. */
    fixturesHash: sha256Schema,
    fixtures: z.int().min(1).max(16),
    passed: z.boolean(),
    failure: z
      .strictObject({
        fixture: z.int().min(0).max(15).nullable(),
        reason: z.enum(migrationFixtureReasons),
        issues: z.array(z.string().max(500)).max(20),
      })
      .nullable(),
  })
  .refine(({ passed, failure }) => passed === (failure === null), {
    message: "A migration's evidence fails exactly when it names a failure",
  });

export type MigrationEvidence = z.infer<typeof migrationEvidenceSchema>;

/** A release's manifest (spec 16.1). */
export const releaseManifestSchema = z.strictObject({
  formatVersion: z.literal(releaseFormatVersion),
  resourceId: z.string().min(1).max(128),
  resourceVersion: z.int().min(1),
  sourceTreeHash: sha256Schema,
  /**
   * SHA-256 of the version's definition, as its row holds it (its
   * text, `definitionText`): the stable IDs its schema is applied by, kept apart
   * from the source tree, so the release pins both.
   */
  definitionHash: sha256Schema,
  schemaHash: sha256Schema,
  contractHash: sha256Schema,
  sdkVersion: z.string().min(1).max(128),
  /** The version of the kit App pages are built with (`@grasp-os/app-kit`). */
  uiVersion: z.string().min(1).max(128),
  compilerVersion: z.string().min(1).max(128),
  dependencyLockHash: sha256Schema,
  target: z.enum(["app", "workflow", "store"]),
  dataStoreBindings: z.array(dataStoreBindingSchema).max(16),
  artifacts: z
    .array(releaseArtifactSchema)
    .min(1)
    .max(releaseArtifacts)
    // One artifact per path: a load keeps one text per path, so a second
    // entry would be verified and then never be what runs.
    .refine(
      (artifacts) =>
        new Set(artifacts.map(({ path }) => path)).size === artifacts.length,
      { message: "Two artifacts can't share a path" }
    ),
  bindings: z.array(resourceBindingSchema).max(64),
  verificationReportHash: sha256Schema,
  /** One per explicit migration the App declares, in its order. */
  migrationEvidence: z.array(migrationEvidenceSchema).max(16),
  /** Addresses of the pages built in this release, in routeTree order (absent on older releases). */
  pages: z.array(z.string()).optional(),
  // Always `unreviewed` as sealed: trust is never the manifest's to say
  // (revocation is the host's record).
  artifactTrust: z.literal("unreviewed"),
});

export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;

/** Where a release's check evidence is among its artifacts. */
export const checkEvidencePath = ".grasp/verification.json";

/**
 * What the host observed checking a release as it sealed it: never a
 * claim of the compiler's or of App code, and never a verdict on its own,
 * only hashes of what the checks read and made, against the identities
 * they were made for. Sealed as an artifact (`checkEvidencePath`) whose
 * hash the manifest names (`verificationReportHash`); loading recomputes
 * every hash it can from the sealed artifacts and refuses the release
 * unless each, and each identity, is the manifest's
 * (apps/core/src/check-evidence.ts). Strict: no field a report adds, such
 * as a trust it claims, is ever read.
 */
export const checkEvidenceSchema = z.strictObject({
  formatVersion: z.literal(releaseFormatVersion),
  /** The source checked. */
  source: z.strictObject({
    resourceId: z.string().min(1).max(128),
    sourceTreeHash: sha256Schema,
    definitionHash: sha256Schema,
  }),
  /** The release it was checked as. */
  candidate: z.strictObject({
    resourceVersion: z.int().min(1),
    contractHash: sha256Schema,
    schemaHash: sha256Schema,
  }),
  /** What it was checked with. */
  profile: z.strictObject({
    target: z.enum(["app", "workflow", "store"]),
    compilerVersion: z.string().min(1).max(128),
    sdkVersion: z.string().min(1).max(128),
    uiVersion: z.string().min(1).max(128),
  }),
  /** SHA-256 of what the checks read and made, each canonical JSON but the texts. */
  observed: z.strictObject({
    /** The inspection's text as the sandbox answered it: not sealed, so not recomputed. */
    inspection: sha256Schema,
    /** The registration the inspection read. */
    manifest: sha256Schema,
    /** The modules the type check passed, by flat name. */
    checkedModules: sha256Schema,
    /** The SDK modules the inspection ran with, by name. */
    sdkModules: sha256Schema,
    /** What running the explicit migrations on their fixtures found. */
    migrations: sha256Schema,
  }),
});

export type CheckEvidence = z.infer<typeof checkEvidenceSchema>;
export type ReleaseArtifact = z.infer<typeof releaseArtifactSchema>;
export type DataStoreBinding = z.infer<typeof dataStoreBindingSchema>;

/**
 * Why a release couldn't be sealed, loaded or run, and why a version of an
 * App or a workflow is to be published again (`version.outdated`).
 */
export const versionErrors = defineErrorFamily({
  "version.build_failed":
    "This App has errors, so it can't be published. Ask Grasp in the chat to fix them.",
  "version.inspection_failed":
    "This App has errors, so it can't be published. Ask Grasp in the chat to fix them.",
  "version.invalid_manifest":
    "This App has errors, so it can't be published. Ask Grasp in the chat to fix them.",
  "version.store_unbound":
    "This App's data isn't set up, so it can't be published. Contact Grasp support.",
  "version.seal_busy":
    "Publishing took too long and didn't finish. Publish again.",
  "version.seal_slow":
    "Your changes are still being prepared. Publish again in a moment.",
  "version.seal_conflict":
    "Someone else published at the same time. Reload the page, then publish again.",
  "version.not_sealed":
    "This version of the App can't be opened. Someone who builds the App can publish it again.",
  "version.function_undeclared":
    "A server function of this version isn't declared as `export const name = query({ … })`, with one of the six builders of @server/_generated/server called by name, so the App's references can't name it. These details name each one: declare it that way, not through an alias of a builder or a wrapper.",
  "version.unpublished":
    "This version of the App is no longer available. Someone who builds the App can publish it again.",
  "version.export_too_large":
    "This App and its workflows are too large to export in one file.",
  "version.export_secret_found":
    "This App holds what looks like a password or key, so it can't be exported. Ask Grasp in the chat to remove it, then publish and export again.",
  "version.outdated":
    "This has to be published again after a Grasp update. Someone who builds it can do that.",
  "version.manifest_corrupt":
    "This version of the App is damaged and can't be opened. Contact Grasp support.",
  "version.artifact_corrupt":
    "This version of the App is damaged and can't be opened. Contact Grasp support.",
  "version.revoked":
    "An admin turned off this version of the App. Someone who builds it can publish another version.",
  "version.content_revoked":
    "This has the same changes as a version an admin turned off, so it can't be published. Ask Grasp in the chat to change it.",
  "version.mismatch":
    "That reference belongs to another version or contract than the one that runs.",
  "version.functions_in_use":
    "This change would break workflows that use this App. Ask Grasp in the chat to keep what they need.",
  "version.tests_failed":
    "The App's tests fail, so it wasn't published. Ask Grasp in the chat to fix them.",
  "version.tests_unavailable":
    "Grasp can't run this App's tests yet, so it wasn't published. Contact Grasp support.",
  "version.invalid_migration":
    "A change to the App's data has an error, so it wasn't published. Ask Grasp in the chat to fix it.",
  "version.migration_fixtures_failed":
    "A change to the App's existing data failed its check, so it wasn't published. Ask Grasp in the chat to fix it.",
});
