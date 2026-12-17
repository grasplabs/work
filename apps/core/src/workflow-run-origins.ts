import { declaredWorkflows, workflowFingerprint } from "@grasp-os/runtime/host";
import type { BoundWorkflow } from "@grasp-os/runtime/host";
import { versionErrors } from "@grasp-os/shared/app-releases";
import type { AppId } from "@grasp-os/shared/ids";

import type { Release, ReleaseReaderEnv } from "./app-releases.ts";

/** The workflow `alias` declares in `release`, with its fingerprint. */
export const declaredIn = async (
  release: Release,
  alias: string
): Promise<{ declared: BoundWorkflow; fingerprint: string } | undefined> => {
  const declared = declaredWorkflows(release.app, release.workflows).find(
    (workflow) => workflow.alias === alias
  );
  return declared === undefined
    ? undefined
    : { declared, fingerprint: await workflowFingerprint(declared) };
};

type ReadRelease = (version: number) => Promise<Release | null>;

/**
 * Load each version once across the App's aliases in this read. A release
 * gone, revoked or no longer matching its seal makes its runs unavailable.
 */
export const originReleases = (
  env: ReleaseReaderEnv,
  app: AppId
): ReadRelease => {
  const versions = new Map<number, Promise<Release | null>>();
  const read: ReadRelease = async (version) => {
    // The full release loader also reaches the Brain through App builds.
    const { loadRelease } = await import("./app-releases.ts");
    try {
      return await loadRelease(env, app, version);
    } catch (error) {
      if (versionErrors.codeOf(error) !== undefined) {
        return null;
      }
      throw error;
    }
  };
  return async (version) => {
    const loaded = versions.get(version) ?? read(version);
    versions.set(version, loaded);
    return await loaded;
  };
};

/** The starting release must still declare the alias under the same contract. */
export const followsOrigin = async (
  release: Release,
  current: { alias: string; fingerprint: string },
  version: number,
  read: ReadRelease
): Promise<boolean> => {
  if (version === release.manifest.resourceVersion) {
    return true;
  }
  const origin = await read(version);
  const started =
    origin === null ? undefined : await declaredIn(origin, current.alias);
  return started?.fingerprint === current.fingerprint;
};

/** Runs the live binding can show through this alias, with each starting
 * version checked once, regardless of how many runs a page lists. */
export const runsWithFollowableOrigins = async (
  release: Release,
  alias: string,
  runs: readonly {
    id: string;
    workflowId: string;
    originAppVersion: number | null;
  }[],
  read: ReadRelease
): Promise<string[]> => {
  const current = await declaredIn(release, alias);
  if (current?.declared.workflowId === undefined) {
    return [];
  }
  const versions = Map.groupBy(
    runs.filter(({ workflowId }) => workflowId === current.declared.workflowId),
    ({ originAppVersion }) => originAppVersion
  );
  const contract = { alias, fingerprint: current.fingerprint };
  const shown = await Promise.all(
    [...versions].map(async ([version, rows]) =>
      version !== null &&
      (await followsOrigin(release, contract, version, read))
        ? rows.map(({ id }) => id)
        : []
    )
  );
  return shown.flat();
};
