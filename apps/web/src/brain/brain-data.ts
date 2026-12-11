import type { Workspace } from "@grasp-os/shared/brain";
import type { BrainSyncStatus } from "@grasp-os/shared/brain-sources";
import { getRouteApi } from "@tanstack/react-router";

import type { Brain } from "./brain.ts";

/**
 * What every page of the brain is drawn from: the workspace core gave,
 * the brain built from it, and the native sync of each connection the
 * person may see (`brainSources.syncStatus`): null when that read failed,
 * which leaves the rest of the brain to show.
 */
export interface BrainData {
  workspace: Workspace;
  brain: Brain;
  syncs: BrainSyncStatus[] | null;
}

const layout = getRouteApi("/_shell/brain");

/**
 * The brain, as its layout (routes/_shell.brain.tsx) read and built it, for
 * the pages inside it. The layout shows them only once the brain is there.
 */
export const useBrainData = (): BrainData => {
  const loaded = layout.useLoaderData();
  if (loaded.state !== "ready") {
    throw new Error("The brain's pages show only once the brain is read");
  }
  return loaded.data;
};
