import type { WorkflowActionInput } from "@grasp-os/shared/workflow-actions";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { useEffect, useEffectEvent, useState } from "react";

import { callOf, settled, useActions } from "./workflow-actions.ts";
import type { ActionSource, WorkflowActionCall } from "./workflow-actions.ts";
import { documentOf, stepRecordAt } from "./workflow-edit.ts";

// What the actions and App functions a draft calls take and answer, by
// step, as core has them (`workflowResources.actionInput`): a test's sample
// answers start from a shape core will take (test-samples.ts), a call that
// changes something says what it would have been given, and what a call
// answers is offered to later steps detail by detail (step-data.ts).

/** What each step calls, by its ID. */
export type Called = ReadonlyMap<string, WorkflowActionInput>;

export const noneCalled: Called = new Map();

/** The document `source` holds: empty while it doesn't read, as while Grasp's chat writes it. Outside the hook, as `try` is. */
const readDocument = (source: string): Record<string, unknown> => {
  try {
    return documentOf(source);
  } catch {
    return {};
  }
};

const readOf = async (
  actions: ActionSource | undefined,
  call: WorkflowActionCall
) => await settled(async () => await actions?.input(call));

/**
 * What the steps of `source` call, read from `actions` once `wanted` and
 * again as what they call changes: `reading` until it is known. Several
 * steps that call the same share one read. One that can't be read is left
 * out, for its answer to be put together by hand.
 */
export const useCalledFrom = (
  actions: ActionSource | undefined,
  source: string,
  tasks: readonly DiagramTask[],
  wanted: boolean
): { called: Called; reading: boolean } => {
  const document = readDocument(source);
  const calls = tasks.flatMap(({ id, pointer }) => {
    const step = stepRecordAt(document, pointer);
    // One drawn before the draft was changed may be another step by now. A
    // files step's answer is the run's own, whose shape is known.
    const call =
      step?.id === id && step.type === "call" && step.files === undefined
        ? callOf(step, document)
        : undefined;
    return call === undefined ? [] : [{ id, call }];
  });
  const key = JSON.stringify(calls);
  const [read, setRead] = useState<{ key: string; called: Called }>();
  const onRead = useEffectEvent(async (): Promise<Called> => {
    const reads = new Map<string, ReturnType<typeof readOf>>();
    const answers = await Promise.all(
      calls.map(async ({ id, call }) => {
        const same = JSON.stringify(call);
        const reading = reads.get(same) ?? readOf(actions, call);
        reads.set(same, reading);
        const answer = await reading;
        return "value" in answer && answer.value !== undefined
          ? [[id, answer.value] as const]
          : [];
      })
    );
    return new Map(answers.flat());
  });
  const asked = wanted && actions !== undefined && calls.length > 0;
  useEffect(() => {
    let left = false;
    const load = async (): Promise<void> => {
      const called = await onRead();
      if (!left) {
        setRead({ key, called });
      }
    };
    if (asked) {
      void load();
    }
    return () => {
      left = true;
    };
  }, [asked, key]);
  return {
    // What was read before stays while it is read again, with what was typed.
    called: read?.called ?? noneCalled,
    reading: asked && read?.key !== key,
  };
};

/** `useCalledFrom` the actions the page has. */
export const useCalled = (
  source: string,
  tasks: readonly DiagramTask[],
  wanted: boolean
) => useCalledFrom(useActions(), source, tasks, wanted);
