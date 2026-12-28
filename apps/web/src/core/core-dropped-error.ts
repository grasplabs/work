import { t } from "@lingui/core/macro";

import { failureText } from "../errors/error-words.ts";

/**
 * The connection a call went on dropped before core answered it
 * (`CoreConnection.withSession`). A read is made again on the next
 * connection (`Repeat`), and one that drops there too says Grasp can't be
 * reached; so this, and its message, says no more than that Grasp didn't
 * answer, which is true of a read and a change alike. Whether a change
 * went through is unknown: what the person reads of a change that failed
 * so is `changeFailureText`'s. Like any connection failure it carries no
 * `code`, and never the socket's own words.
 */
export class CoreDroppedError extends Error {
  constructor(cause: unknown) {
    super(t`Grasp can't be reached right now. Try again in a moment.`, {
      cause,
    });
    this.name = "CoreDroppedError";
  }
}

/**
 * What a change whose connection dropped before core answered says
 * (`changeFailureText`): that it may have gone through. A row that says
 * its save failed in words of its own says this alone (`SettingRow`).
 */
export const droppedChangeText = (): string =>
  t`The connection to Grasp dropped before this was confirmed. It may have gone through: check before you try again.`;

/**
 * What the person reads of a change that failed (`useCoreAction`, and
 * every change made outside it): core's reason, with its reference; or,
 * when its connection dropped before core answered, that it may have gone
 * through, as core may have made it, so it is looked at before it is made
 * again. Only for a change: a read that drops is read again
 * (`readWithin`).
 */
export const changeFailureText = (error: unknown): string =>
  error instanceof CoreDroppedError ? droppedChangeText() : failureText(error);
