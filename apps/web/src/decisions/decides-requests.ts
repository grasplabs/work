import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

// Who is shown what waits (`home/read-waiting.ts`): what they may act on
// follows from their role.

/** Who counts what waits: what they may act on follows from their role. */
export type Viewer = Pick<Identity, "role">;

/** Whether permission requests wait on this person: admins decide them. */
export const decidesRequests = (viewer: Viewer): boolean =>
  isAdmin(viewer.role);
