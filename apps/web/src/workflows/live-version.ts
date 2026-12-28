import type { WorkflowResourceVersion } from "@grasp-os/shared/workflow-resources";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import type { Session } from "../core/core.ts";
import type { Loaded } from "../core/load-from-core.tsx";

// A workflow's live version, for what it uses. The page's versions are a
// listing read beside the workflow: it can fail, come from just before the
// publication or not reach back to the live one, so a live version it lacks
// is read by itself.

/** Version `live` among those the page read, if it is there. */
export const listedVersion = (
  versions: Loaded<WorkflowResourceVersion[]>,
  live: number | null
): WorkflowResourceVersion | undefined =>
  versions.state === "ready"
    ? versions.data.find(({ version }) => version === live)
    : undefined;

/** Version `version` of `workflow`, by itself. */
export const readVersion = async (
  session: Session,
  workflow: string,
  version: number
): Promise<WorkflowResourceVersion> => {
  const read = await session.versions.get(
    { kind: "workflow", id: workflow },
    version
  );
  if (read.kind !== "workflow") {
    throw new TypeError("Not a workflow's version");
  }
  return read;
};

/**
 * Version `live` of `workflow`: from the page's versions, else read by
 * itself, again with `again`; undefined while that is read, and ready with
 * none before one is live. Once had it is kept, as a version never changes,
 * whatever the page's own list comes back with later.
 */
export const useLiveVersion = (
  workflow: string,
  live: number | null,
  versions: Loaded<WorkflowResourceVersion[]>
): {
  loaded: Loaded<WorkflowResourceVersion | undefined> | undefined;
  again: () => void;
} => {
  const listed = listedVersion(versions, live);
  const { loaded, current, again } = useHeldCoreRead(
    `${workflow}/${live}`,
    async (session) =>
      live === null
        ? undefined
        : (listed ?? (await readVersion(session, workflow, live)))
  );
  if (live === null || listed !== undefined) {
    return { loaded: { state: "ready", data: listed }, again };
  }
  return { loaded: current ? loaded : undefined, again };
};
