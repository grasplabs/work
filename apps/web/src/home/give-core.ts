import { errorCodeOf, isExpectedError } from "@grasp-os/shared/errors";

import { changeFailureText } from "../core/core-dropped-error.ts";
import type { Session } from "../core/core.ts";
import type { useCore } from "../core/use-core.ts";

/** What core answered once through, else why it wasn't. */
export type Given<T> =
  | { went: true; value: T }
  | { went: false; reason: string; code: string | undefined; closed: boolean };

/**
 * Gives `work` to core: what it answered once through, else why it
 * wasn't. Outside components, as the React Compiler can't compile `try`.
 */
export const giveToCore = async <T>(
  core: ReturnType<typeof useCore>,
  work: (session: Session) => Promise<T>
): Promise<Given<T>> => {
  try {
    return { went: true, value: await core.withSession(work) };
  } catch (error) {
    return {
      went: false,
      reason: changeFailureText(error),
      code: errorCodeOf(error),
      closed: isExpectedError(error) && error.code === "brain.gap_closed",
    };
  }
};
