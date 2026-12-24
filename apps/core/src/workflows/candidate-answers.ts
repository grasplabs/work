import type { Json } from "@grasp-os/shared/json";
import {
  workflowCandidateEventAnswerSchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type { SealedTask } from "@grasp-os/workflow-schema/sealed";

// Which of a draft's test run's `fixtures` answers each of its steps
// (`workflowCandidateStartSchema`): the step's own, under
// `<key>/<step ID>`, else the one its key's steps share, under `<key>`: a
// binding's alias, or `<alias>/<function ID>` for an App function. Keys are
// only ever built from the build's own tasks, never taken apart. No two
// mean the same: aliases, function IDs and step IDs hold no `/`, and an
// App's or a Soul's alias is no other binding's (`workflow.duplicate_alias`).

type Fixtures<Result> = Readonly<Record<string, { readonly result: Result }>>;

/**
 * The key task `task`'s answer may be shared under, an event wait's its
 * events binding's alias; none if it calls and awaits nothing.
 */
const sharedKeyOf = (task: SealedTask): string | undefined => {
  if (task.kind === "listen") {
    return task.listen.binding;
  }
  if (task.kind !== "call" || task.call.name === "grasp.sleepUntil") {
    return undefined;
  }
  return task.call.name === "grasp.app"
    ? `${task.call.binding}/${task.call.function}`
    : task.call.binding;
};

/** The answer each of `tasks` gets from `fixtures`, by its step's ID. */
export const candidateAnswers = (
  tasks: readonly SealedTask[],
  fixtures: Fixtures<Json>
): ReadonlyMap<string, Json> =>
  new Map(
    tasks.flatMap((task): [string, Json][] => {
      const shared = sharedKeyOf(task);
      if (shared === undefined) {
        return [];
      }
      const given = [`${shared}/${task.id}`, shared].find((key) =>
        Object.hasOwn(fixtures, key)
      );
      const answer = given === undefined ? undefined : fixtures[given];
      return answer === undefined ? [] : [[task.id, answer.result]];
    })
  );

/**
 * Refuses a key of `fixtures` that names a step under a key the draft
 * calls, but none of that key's steps (mistyped, or gone from the draft):
 * its step would otherwise take the shared answer without a word.
 */
export const requireStepsNamed = (
  tasks: readonly SealedTask[],
  fixtures: Fixtures<unknown>
): void => {
  const called = new Set<string>();
  const steps = new Set<string>();
  for (const task of tasks) {
    const shared = sharedKeyOf(task);
    if (shared !== undefined) {
      called.add(`${shared}/`);
      steps.add(`${shared}/${task.id}`);
    }
  }
  const unknown = Object.keys(fixtures).filter(
    (key) =>
      !steps.has(key) && [...called].some((prefix) => key.startsWith(prefix))
  );
  if (unknown.length > 0) {
    throw workflowResourceErrors.create("workflow.resource_invalid", {
      issues: unknown.map(
        (key) => `fixtures.${key}: No step of the draft makes this call.`
      ),
    });
  }
};

/**
 * Refuses an event wait's answer in `fixtures` that isn't one
 * (`workflowCandidateEventAnswerSchema`), or that would go unread: only a
 * test run that simulates its waits (`simulateWaits`) takes one.
 */
export const requireEventAnswers = (
  tasks: readonly SealedTask[],
  fixtures: Fixtures<unknown>,
  simulateWaits: boolean
): void => {
  const keys = new Set(
    tasks.flatMap((task) =>
      task.kind === "listen"
        ? [task.listen.binding, `${task.listen.binding}/${task.id}`]
        : []
    )
  );
  const issues = Object.entries(fixtures).flatMap(([key, { result }]) => {
    if (!keys.has(key)) {
      return [];
    }
    if (!simulateWaits) {
      return [
        `fixtures.${key}: Only a test with \`simulateWaits\` takes an answer for an event wait.`,
      ];
    }
    return workflowCandidateEventAnswerSchema.safeParse(result).success
      ? []
      : [
          `fixtures.${key}: Give \`{ timedOut: true }\`, or \`{ timedOut: false, event: { type, data } }\`.`,
        ];
  });
  if (issues.length > 0) {
    throw workflowResourceErrors.create("workflow.resource_invalid", {
      issues,
    });
  }
};
