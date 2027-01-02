import { errorCodeOf } from "@grasp-os/shared/errors";
import { draftSealFailures } from "@grasp-os/shared/functions";

import type { CoreConnection } from "../core/core-connection.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import type { Session } from "../core/core.ts";
import { codeText } from "../errors/error-words.ts";

// What the page says when core refuses to publish the draft of an App or
// a workflow (share-with-team.tsx), or to restore or discard it
// (draft-history.tsx, Discard in publish-popover.tsx): the page's words for
// the refusal's code (errors/error-words.ts), or core's.

/**
 * Why publishing didn't go through, as the page says it: every refusal
 * of server code that doesn't build in `version.build_failed`'s words.
 */
export const publishFailureText = (error: unknown): string => {
  const code = errorCodeOf(error);
  return code !== undefined && draftSealFailures.has(code)
    ? codeText("version.build_failed", changeFailureText(error))
    : changeFailureText(error);
};

/** Whether core refused because the draft moved since it was read. */
export const isConflict = (error: unknown): boolean =>
  errorCodeOf(error) === "draft.conflict";

/** How a change against core went: its answer, or why it didn't go through. */
export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Runs `action` on the signed-in person's session over `core`, with no
 * time limit of a page's read (a publish checks and builds the draft):
 * its answer, or core's refusal, for the page to say in its own words.
 * Outside components, as the React Compiler can't compile `try`.
 */
export const askCore = async <T>(
  core: Pick<CoreConnection, "withSession">,
  action: (session: Session) => Promise<T>
): Promise<Settled<T>> => {
  try {
    return { ok: true, value: await core.withSession(action) };
  } catch (error) {
    return { ok: false, error };
  }
};
