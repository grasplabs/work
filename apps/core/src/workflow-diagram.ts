import type {
  DiagramApp,
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { stepListsOf } from "@grasp-os/workflow-schema/format";
import type {
  Permissions,
  Step,
  WorkflowDocument,
} from "@grasp-os/workflow-schema/format";

// A workflow's diagram, drawn from its checked grasp-workflow/2 document:
// each step by its stable ID, in order, with every list of steps it holds,
// whether a run takes it or not. It reads the document's structure only:
// nothing is evaluated, and what a step says through an expression is
// never shown as a value. Titles are display text. Text that doesn't pass
// the format draws an empty diagram: only a checkpoint, which passed, or
// a published version is ever drawn. Which app a `call` step acts in is
// the reader's to know or not: `stepAppsOf` (workflows/step-apps.ts)
// says, and the diagram only carries it.

/** The app each `call` step acts in, by the alias it names: a connection's, an App's. */
export interface StepApps {
  connections: ReadonlyMap<string, DiagramApp>;
  apps: ReadonlyMap<string, DiagramApp>;
}

/** The app `step` acts in, where `known` says. */
const appOf = (step: Step, known: StepApps): DiagramApp | null => {
  if (step.type !== "call") {
    return null;
  }
  if ("connection" in step) {
    return known.connections.get(step.connection) ?? null;
  }
  return "app" in step ? (known.apps.get(step.app) ?? null) : null;
};

/** What a step does, as its literal fields say it. */
/** The document's App permissions, by alias, as a step's detail reads them. */
type AppsOf = Permissions["apps"];

const detailOf = (step: Step, apps: AppsOf): string | null => {
  switch (step.type) {
    case "call": {
      if ("connection" in step) {
        return `${step.connection} · ${step.action}`;
      }
      if ("files" in step) {
        return `${step.files} · ${step.action}`;
      }
      // An App's function by the path its permission names it by: the
      // readable hint, never the ID people can't read.
      if ("app" in step) {
        const path = apps?.[step.app]?.functions[step.function];
        return `${step.app} · ${path ?? step.function}`;
      }
      return `${step.brain} · ${step.action}`;
    }
    case "generate": {
      return "ai";
    }
    case "decide": {
      return step.decision;
    }
    case "waitForEvent": {
      return step.events;
    }
    case "wait": {
      return "for" in step ? step.for : null;
    }
    case "raise": {
      return step.error.code;
    }
    case "forEach":
    case "if":
    case "try": {
      return null;
    }
    default: {
      return step satisfies never;
    }
  }
};

/** A list a step holds, by its path, as the diagram names its scope. */
const scopeKinds = new Map<string, DiagramScope["kind"]>([
  ["then", "then"],
  ["else", "else"],
  ["try", "try"],
  ["catch/do", "catch"],
  ["do", "each"],
]);

const tasksOf = (
  steps: readonly Step[],
  pointer: string,
  apps: AppsOf,
  known: StepApps
): DiagramTask[] =>
  steps.map((step, index) => {
    const at = `${pointer}/${index}`;
    return {
      id: step.id,
      pointer: at,
      kind: step.type,
      label: step.title ?? null,
      detail: detailOf(step, apps),
      guarded: step.if !== undefined,
      app: appOf(step, known),
      next: { kind: "continue" },
      scopes: stepListsOf(step).flatMap(({ path, steps: inner }) => {
        const kind = scopeKinds.get(path);
        return kind === undefined
          ? []
          : [
              {
                kind,
                // A loop's steps run for each item, while its `while` holds.
                name: kind === "each" ? "item" : null,
                guarded: step.type === "forEach" && step.while !== undefined,
                next: null,
                tasks: tasksOf(inner, `${at}/${path}`, apps, known),
              },
            ];
      }),
    };
  });

/** The checked document `source` is, or undefined for text that doesn't pass the format. */
export const checkedDocument = (
  source: string
): WorkflowDocument | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    return undefined;
  }
  const checked = checkWorkflow(json);
  return checked.ok ? checked.workflow.document : undefined;
};

/** The diagram of `document`, each `call` step with its app as `known` says. */
export const workflowDiagram = (
  document: WorkflowDocument | undefined,
  known: StepApps
): WorkflowDiagram =>
  document === undefined
    ? { tasks: [] }
    : {
        tasks: tasksOf(
          document.steps,
          "/steps",
          document.permissions?.apps,
          known
        ),
      };
