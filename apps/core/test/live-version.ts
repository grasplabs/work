import type { LiveVersion } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";

import { draftRevised } from "../src/drafts.ts";
import { kinds } from "../src/publish.ts";

/**
 * Makes App `app`'s committed `version` the one live, for `by`, one of its
 * builders, as a publish makes the version it built live (its kind's
 * `activate`, over the version live now, then tells the pages following
 * its draft): how a test runs a version it committed without publishing
 * a draft.
 */
export const makeLive = async (
  env: Env,
  by: Identity,
  app: string,
  version: number
): Promise<LiveVersion> => {
  const label = await kinds.app.activate(env, by, app, {
    version,
    basedOn: await kinds.app.currentVersion(env, app),
    alongside: async () => await Promise.resolve([]),
  });
  draftRevised(env, { kind: "app", id: app });
  return { subject: { kind: "app", id: app }, version, label };
};
