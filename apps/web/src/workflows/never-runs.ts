import { isRecord } from "@grasp-os/shared/json";

import { documentOf, listsIn, own, stepsIn } from "./draft-document.ts";
import type { JsonRecord } from "./draft-document.ts";

// Where a run always ends, and the steps that never run for it.

/** Whether a run always ends at `step`: a Stop or an early finish with no rule of its own, or a branch each way of which comes to one. */
const alwaysStops = (step: JsonRecord): boolean => {
  if (own(step, "if") !== undefined) {
    return false;
  }
  return (
    step.type === "raise" ||
    step.type === "end" ||
    (step.type === "if" &&
      (["then", "else"] as const).every((way) => {
        const list = own(step, way);
        return (
          Array.isArray(list) &&
          list.some((each) => isRecord(each) && alwaysStops(each))
        );
      }))
  );
};

/** Whether no run of `document` comes to its End: one of its own steps always ends it before. */
export const endsBefore = (document: JsonRecord): boolean => {
  const steps = own(document, "steps");
  return (
    Array.isArray(steps) &&
    steps.some((each) => isRecord(each) && alwaysStops(each))
  );
};

/**
 * The steps of `document` that never run, those they hold too, by ID, each
 * with the step before it in its list that always stops the run. What
 * follows a try whose steps stop still runs: that is what it is for.
 */
export const neverRuns = (
  document: JsonRecord
): ReadonlyMap<string, Readonly<JsonRecord>> => {
  const never = new Map<string, Readonly<JsonRecord>>();
  const go = (list: readonly unknown[]): void => {
    let stop: JsonRecord | undefined;
    for (const step of list.filter((each) => isRecord(each))) {
      if (stop !== undefined) {
        for (const each of stepsIn([step])) {
          never.set(String(each.id), stop);
        }
        continue;
      }
      for (const inner of listsIn(step)) {
        go(inner);
      }
      stop = alwaysStops(step) ? step : undefined;
    }
  };
  const steps = own(document, "steps");
  go(Array.isArray(steps) ? steps : []);
  return never;
};

/** What always stops the run (a Stop, or a branch each way of which does) that `after` leaves a step behind which `before` didn't, if it does. */
export const strandedBy = (
  before: string,
  after: string
): Readonly<JsonRecord> | undefined => {
  const already = neverRuns(documentOf(before));
  return [...neverRuns(documentOf(after))].find(
    ([id]) => !already.has(id)
  )?.[1];
};
