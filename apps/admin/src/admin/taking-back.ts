/**
 * What staff read of a take-back of an offboarded organization, on
 * Platform's Offboarded page and on its own page: going on, or stopped
 * before it finished with why (apps/deployer/src/hosting/offboarding.ts).
 */
import type { OffboardedClient } from "@grasp-os/shared/deployer/hosting";
import { operationErrorWords } from "@grasp-os/shared/deployer/stop-words";

/** Where its take-back stands, in plain words; null when none was started. */
export const takingBackWords = (
  takingBack: OffboardedClient["takingBack"]
): string | null => {
  if (takingBack === null) {
    return null;
  }
  if (takingBack.state === "running") {
    return "Taking it back now.";
  }
  const why =
    takingBack.code === null
      ? "It was cut off before it finished."
      : operationErrorWords(takingBack.code);
  return `Taking it back didn't finish, so its Grasp is stopped again. ${why}`;
};
