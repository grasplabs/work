// An app's state from its accounts': the one rule a connector's row, the panel and the page's head
// share.
import type { ConnectorState } from "./model";

/**
 * An app's state from its accounts' states: `works` when every one works; when none works, the
 * first that ran out (`sign-in` before `reconnect`); otherwise `needs-you`. Undefined with none.
 */
export const rollUp = (
  states: readonly ConnectorState[]
): ConnectorState | undefined => {
  if (states.length === 0) {
    return undefined;
  }
  if (states.every((state) => state === "works")) {
    return "works";
  }
  if (states.includes("works") || states.includes("needs-you")) {
    return "needs-you";
  }
  return states.includes("sign-in") ? "sign-in" : "reconnect";
};
