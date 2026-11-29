import { t } from "@lingui/core/macro";

/**
 * What the page says of a call whose connection dropped before core
 * answered it, in the page's language: core may have made it or not.
 */
const droppedUnder = (): string =>
  t`The connection to Grasp dropped before this was confirmed. It may have gone through: check before you try again.`;

/**
 * The connection a call went on dropped before core answered it
 * (`CoreConnection.withSession`): whether core made it is unknown, so it is
 * never made again by itself unless it is safe twice (`Repeat`). Like
 * any connection failure it carries no `code`. Its message is what the
 * person reads, never the socket's own words.
 */
export class CoreDroppedError extends Error {
  constructor(cause: unknown) {
    super(droppedUnder(), { cause });
    this.name = "CoreDroppedError";
  }
}
