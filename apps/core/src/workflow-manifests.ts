import {
  releaseArtifactSchema,
  versionErrors,
} from "@grasp-os/shared/app-releases";
import { generatorVersion } from "@grasp-os/workflow-schema/generate";
import { z } from "zod";

// What a workflow version's manifest says of its build, read without
// loading it (workflow-builds.ts loads it): the build it seals, and
// whether this release reads it at all. What an earlier platform release
// sealed is `version.outdated`, to publish again (versions.ts).

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * A version's build, as its manifest seals it: every definition that
 * passes generates (`generateWorkflow`), so every version has one. Only
 * a build of today's generator loads: one an earlier generator made seals
 * an SDK the run host's engine no longer fits, and is refused as a format
 * this host doesn't read (`buildOf`), before any run of it starts.
 */
export const sealedBuildSchema = z.strictObject({
  generator: z.literal(generatorVersion),
  compilerVersion: z.string().min(1).max(128),
  /** The executable identity: see workflow-builds.ts, `identityOf`. */
  hash: sha256Schema,
  artifacts: z.array(releaseArtifactSchema).min(1).max(256),
});

export type SealedBuild = z.infer<typeof sealedBuildSchema>;

/** Where a version's manifest holds its build. */
const manifestBuildSchema = z.object({ build: sealedBuildSchema });

/**
 * The format of a version's manifest, and of a test run's: 4 since it
 * names no profile (the definition's `$schema` says its format), its
 * contract's version is `contractVersion`, and its build holds no copy of
 * the definition nor a source map; 3 since a Brain call step recalls or
 * reads skills, never searches or reads a source (`brainActions`); 2 when
 * the contract it seals named what a run takes and answers `args` and
 * `returns`.
 */
export const workflowManifestFormat = 4;

/** What a manifest says of its format, before anything else. */
const manifestFormatSchema = z.object({
  formatVersion: z.literal(workflowManifestFormat),
});

/**
 * Refuses (`version.outdated`) a manifest of another format
 * than this host's: what an earlier platform release published. Read
 * before the rest of it, so its version is told to be published again,
 * never read as this format nor taken for one that was changed
 * (`workflow.version_corrupt`).
 */
export const requireManifestFormat = (manifest: unknown): void => {
  if (!manifestFormatSchema.safeParse(manifest).success) {
    throw versionErrors.create("version.outdated");
  }
};

/**
 * The build a version's manifest text seals. A manifest of another format
 * (`requireManifestFormat`), or of a shape this host doesn't read, is
 * `version.outdated`: what an earlier platform release
 * published, to be published again, never taken for one that was changed.
 */
export const buildOf = (manifest: string): SealedBuild => {
  const read: unknown = JSON.parse(manifest);
  requireManifestFormat(read);
  const parsed = manifestBuildSchema.safeParse(read);
  if (!parsed.success) {
    throw versionErrors.create("version.outdated");
  }
  return parsed.data.build;
};

/**
 * Refuses a build published before seals (`seal` null): of another
 * format, to publish again.
 */
export const requireSeal = (seal: string | null): void => {
  if (seal === null) {
    throw versionErrors.create("version.outdated");
  }
};
