import { draftSealFailures } from "@grasp-os/shared/functions";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";

// What the page says when core refuses to publish the draft of an App or
// a workflow (share-with-team.tsx), or to restore or discard it
// (draft-history.tsx, Undo in share-with-team.tsx): the page's words for
// the refusal's code (error-words.ts), or core's.

/** The code of a refusal from core, if it has one. */
const codeOf = (error: unknown): string | undefined => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" ? code : undefined;
};

/** What every refusal of server code that doesn't build says. */
const sealFailed = msg`This App has errors, so it can't be published. Ask Grasp in the chat to fix them.`;

/** Why publishing didn't go through, as the page says it. */
export const publishFailureText = (error: unknown): string => {
  const code = codeOf(error);
  return code !== undefined && draftSealFailures.has(code)
    ? i18n._(sealFailed)
    : changeFailureText(error);
};

/** Whether core refused because the draft moved since it was read. */
export const isConflict = (error: unknown): boolean =>
  codeOf(error) === "draft.conflict";

/** How a change against core went: its answer, or why it didn't go through. */
export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Runs `action` on the signed-in person's session over `core`, with no
 * time limit of a page's read (a publish checks and builds the draft):
 * its answer, or core's refusal, for the page to say in its own words.
 * Outside components, as the React Compiler can't compile `try`.
 */
export const settled = async <T>(
  core: Pick<CoreConnection, "withSession">,
  action: (session: Session) => Promise<T>
): Promise<Settled<T>> => {
  try {
    return { ok: true, value: await core.withSession(action) };
  } catch (error) {
    return { ok: false, error };
  }
};
