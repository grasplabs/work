import type { AppId } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";

import { draftOf, saveDraft } from "../src/apps/drafts/drafted.ts";
import type {
  GateAnswer,
  GateBuilds,
  GateVerdict,
} from "../src/apps/drafts/gate.ts";
import type { Acting } from "../src/auth/identity.ts";
import { appPreview } from "../src/platform/durable-objects.ts";

// A draft's builds as its App's gate made them (apps/drafts/gate.ts), in the
// App's object: what the write that made a revision, the turn's check and
// publishing look up, for tests that read the gate's pages, server or
// lint build of a draft written as its writers write it.

/**
 * The gate's verdict of App `app`'s draft at `revision`, `answered` if
 * given (a write's own answer, apps/drafts/drafted.ts `saveDraft`): looked up
 * again while its build outlasts the build wait (`pending`), as the next
 * check finds it, since a loaded runner's cold build may. Throws once a
 * newer revision passed it over.
 */
export const gateVerdict = async (
  app: AppId,
  revision: number,
  answered?: GateAnswer
): Promise<{ outcome: GateVerdict; builds: GateBuilds }> => {
  let answer = answered ?? (await appPreview(env, app).checked(revision));
  while (answer.outcome === "pending") {
    // oxlint-disable-next-line no-await-in-loop -- the next check of the same build
    answer = await appPreview(env, app).checked(revision);
  }
  if (answer.outcome === "superseded") {
    throw new Error(
      `Revision ${revision} of the draft was passed over by ${answer.by.revision}`
    );
  }
  return answer;
};

/**
 * `changes` (null deletes a path) written into App `app`'s draft over its
 * revision now, as `by`'s own save (apps/drafts/drafted.ts `saveDraft`), and
 * its gate's verdict (`gateVerdict`) with the revision written.
 */
export const savedVerdict = async (
  app: AppId,
  by: Acting,
  changes: Record<string, string | null>
): Promise<{ revision: number; outcome: GateVerdict; builds: GateBuilds }> => {
  const { revision } = await draftOf(env, app);
  const written = await saveDraft(
    env,
    app,
    revision,
    { changes },
    { by, detail: { files: Object.keys(changes).length } }
  );
  return {
    revision: written.revision,
    ...(await gateVerdict(app, written.revision, written.gate)),
  };
};
