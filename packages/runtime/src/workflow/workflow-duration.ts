import { sealedBuildLimits } from "@grasp-os/shared/sealed-builds";
import { durationMs } from "@grasp-os/shared/workflow-durations";

import { invalidCall } from "./workflow-error.ts";
import type { Duration } from "./workflow-steps.ts";

/** `duration`'s milliseconds: refused unless it is one of up to a year. */
export const millisecondsOf = (duration: Duration): number => {
  const ms = durationMs(duration);
  if (ms === undefined || ms > sealedBuildLimits.deadlineMs) {
    throw invalidCall(`"${duration}" isn't a duration of up to a year`);
  }
  return ms;
};
