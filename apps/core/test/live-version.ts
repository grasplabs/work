import type { LiveVersion } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";

import { appKind } from "../src/apps.ts";
import { draftOf, draftRevised } from "../src/drafts.ts";
import { kinds, publish, restoreVersion } from "../src/publish.ts";

/**
 * Makes App `app`'s committed `version` the one live, for `by`, one of its
 * builders, as a publish makes the version it built live (its kind's
 * `activate`, over the version live now, then tells the pages following
 * its draft): how a test runs a version it committed without publishing
 * a draft. Only a version newer than the live one, never live before, as
 * a publish only ever makes live.
 */
export const makeLive = async (
  env: Env,
  by: Identity,
  app: string,
  version: number
): Promise<LiveVersion> => {
  const basedOn = await kinds.app.currentVersion(env, app);
  // As a publish only ever does: a version newer than the one live.
  if (basedOn !== null && version <= basedOn) {
    throw new Error(`Version ${version} isn't newer than ${basedOn}, live`);
  }
  const label = await kinds.app.activate(env, by, app, {
    version,
    basedOn,
    alongside: async () => await Promise.resolve([]),
  });
  draftRevised(env, { kind: "app", id: app });
  return { subject: { kind: "app", id: app }, version, label };
};

/**
 * Version `version` of App `app` restored from History as its draft by
 * `by`, and published, as a builder goes back to it (publish.ts).
 */
export const restoredAndPublished = async (
  env: Env,
  by: Identity,
  app: string,
  version: number
): Promise<LiveVersion> => {
  const { revision } = await draftOf(env, appKind, app);
  const restored = await restoreVersion(
    env,
    appKind,
    by,
    app,
    version,
    revision
  );
  return await publish(env, appKind, by, app, restored.revision);
};
