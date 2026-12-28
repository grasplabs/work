import { connectErrors } from "@grasp-os/shared/connect";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { authErrors } from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { codeText } from "./error-words.ts";

/** One family of coded errors, as `defineErrorFamily` makes it. */
interface Family<Code extends string> {
  codeOf: (error: unknown) => Code | undefined;
  create: (code: Code) => Error;
}

/** `family`'s message for `code`, if the code is one of its own. */
const messageIn = <Code extends string>(
  family: Family<Code>,
  code: string
): string | undefined => {
  const known = family.codeOf({ code });
  return known === undefined ? undefined : family.create(known).message;
};

/** Core's message for `code`, if it is a code a flow comes back with that the page knows. */
const knownMessage = (code: string): string | undefined =>
  messageIn(connectionErrors, code) ??
  messageIn(connectErrors, code) ??
  messageIn(roleErrors, code) ??
  messageIn(authErrors, code);

// Any other code: core's callback sends `internal.unexpected` when finishing
// failed on Grasp's side (connections/callback.ts `errorCodeOf`).
const fallback = msg`The connection didn't finish because of a problem on Grasp's side. Try connecting again.`;

/**
 * What a flow that didn't finish says, by the code core's callback sends
 * back in `?connectionError=`: the page's words for it (error-words.ts),
 * or core's message for a known code the page has none for. Anyone can put
 * anything in a link, so the page never shows the value itself.
 */
export const connectionErrorMessage = (code: string): string => {
  const known = knownMessage(code);
  return known === undefined ? i18n._(fallback) : codeText(code, known);
};

/** Whether `code` is one the page knows, not one said as a problem on Grasp's side. */
export const isKnownConnectionCode = (code: string): boolean =>
  knownMessage(code) !== undefined;
