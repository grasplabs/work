import { isExpectedError } from "@grasp-os/shared/errors";

import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { codeOf } from "../error-words.ts";
import type { useCore } from "../use-core.ts";

/** What core answered once through, else why it wasn't. */
export type Given<T> =
  | { went: true; value: T }
  | { went: false; reason: string; code: string | undefined; closed: boolean };

/**
 * Gives `work` to core: what it answered once through, else why it
 * wasn't. Outside components, as the React Compiler can't compile `try`.
 */
export const give = async <T>(
  core: ReturnType<typeof useCore>,
  work: (session: Session) => Promise<T>
): Promise<Given<T>> => {
  try {
    return { went: true, value: await core.withSession(work) };
  } catch (error) {
    return {
      went: false,
      reason: changeFailureText(error),
      code: codeOf(error),
      closed: isExpectedError(error) && error.code === "brain.gap_closed",
    };
  }
};
