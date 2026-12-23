import { startPrefillOf } from "@grasp-os/shared/start-prefill";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import type { CanvasAsk, WorkflowSearch } from "./page-search.ts";

/**
 * What the address asks of a workflow's canvas (`?step=`, `?testRun=`,
 * `?start=`), taken once and taken out of it, so going back or on to this
 * page opens nothing again; the same link pressed again asks again, and
 * moving to another workflow drops what the last one was asked. A `start`
 * that isn't one asks nothing.
 */
export const useCanvasAsk = ({
  workflow,
  step,
  testRun,
  start,
}: Pick<WorkflowSearch, "step" | "testRun" | "start"> & {
  workflow: string;
}): CanvasAsk | undefined => {
  const navigate = useNavigate();
  const asks =
    step !== undefined || testRun !== undefined || start !== undefined;
  const asked = asks
    ? JSON.stringify([workflow, step, testRun, start])
    : undefined;
  const [owner, setOwner] = useState(workflow);
  const [taken, setTaken] = useState<string>();
  const [ask, setAsk] = useState<CanvasAsk>();
  const switched = workflow !== owner;
  if (switched || asked !== taken) {
    if (switched) {
      setOwner(workflow);
    }
    setTaken(asked);
    if (asks) {
      setAsk({ step, testRun, start: startPrefillOf(start) });
    } else if (switched) {
      setAsk(undefined);
    }
  }
  useEffect(() => {
    if (asks) {
      void navigate({
        to: ".",
        replace: true,
        search: (before) => ({
          ...before,
          step: undefined,
          testRun: undefined,
          start: undefined,
        }),
      });
    }
  }, [asks, navigate]);
  return ask;
};
