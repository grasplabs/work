import type { LiveVersion } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { drizzle } from "drizzle-orm/d1";

import {
  appKind,
  commitDraft,
  draftDefinition,
  nextVersion,
} from "../src/apps.ts";
import {
  draftOf,
  draftRevised,
  emptyDraftStatements,
  filesOf,
  rebasedOnto,
} from "../src/drafts.ts";
import { kinds, restoreVersion } from "../src/publish.ts";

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
 * `by`, and published as a builder goes back to it: committed as the next
 * version and made live, as publish.ts does but for its check, which a
 * test's App code needn't pass (it is no lint's).
 */
export const restoredAndPublished = async (
  env: Env,
  by: Identity,
  app: string,
  version: number
): Promise<LiveVersion> => {
  const { revision } = await draftOf(env, appKind, app);
  await restoreVersion(env, appKind, by, app, version, revision);
  const id = appIdSchema.parse(app);
  const draft = await rebasedOnto(
    env,
    appKind,
    id,
    await draftOf(env, appKind, id),
    await appKind.liveBase(env, id)
  );
  const defined = await draftDefinition(env, id, draft);
  const { version: made } = await commitDraft(env, by, id, {
    parent: draft.base,
    version: await nextVersion(env, id),
    files: await filesOf(env, appKind, id, draft),
    definition: defined?.definition ?? null,
    again: false,
  });
  const subject = { kind: "app", id } as const;
  const at = new Date();
  // Live with the draft emptied over it, in the one batch, as a publish.
  const label = await kinds.app.activate(env, by, id, {
    version: made,
    basedOn: await kinds.app.currentVersion(env, id),
    alongside: async (live) =>
      await emptyDraftStatements(
        drizzle(env.DB),
        subject,
        { revision: draft.revision, base: made, by, at },
        live
      ),
  });
  draftRevised(env, subject);
  return { subject, version: made, label };
};
