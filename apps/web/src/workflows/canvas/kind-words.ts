import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { useLingui } from "@lingui/react/macro";

import { humanized } from "../../humanized.ts";
import type { StepApp } from "./step-app.tsx";
import { isNamed, spanWords } from "./step-words.ts";

// What each kind of step is and each of its ways is called: the same on
// the canvas, in a step's panel and in the paths of a run. Apart from the
// canvas, so a run's page says it without loading the editor.

/** What a step kind's card says. */
interface KindWords {
  /** Its quiet line, where the step itself says nothing more. */
  line: string;
  /** What such a step does, under the pointer on its mark. */
  hint?: string;
}

/** What each kind of step is, as its card says it. */
export const useStepKindWords = (): ((kind: string) => KindWords) => {
  const { t } = useLingui();
  const words: Record<string, KindWords> = {
    call: {
      line: t({
        message: "Do",
        context: "a workflow step that acts in an app",
      }),
    },
    generate: {
      line: t({ message: "Ask AI", context: "a workflow step" }),
      hint: t`Reads what came in and answers in the fields you name.`,
    },
    decide: {
      line: t({ message: "Ask a person", context: "a workflow step" }),
      hint: t`Someone approves, chooses or fills something in before it goes on.`,
    },
    if: {
      line: t`Yes or no, by a rule`,
      hint: t`Goes one way or the other on a rule.`,
    },
    forEach: {
      line: t`Once for every item`,
      hint: t`Does the steps inside once for every item.`,
    },
    wait: {
      line: t({ message: "Wait", context: "a workflow step" }),
      hint: t`Waits for a time, or until something happens, at most so long.`,
    },
    waitForEvent: {
      line: t`Until something happens`,
      hint: t`Waits for a time, or until something happens, at most so long.`,
    },
    try: {
      line: t`With a way for when it fails`,
    },
    raise: {
      line: t`Stops the run`,
      hint: t`Ends the run as failed and says why.`,
    },
    end: {
      line: t`Finishes the run`,
      hint: t`Ends the run here as completed.`,
    },
    value: {
      line: t({ message: "Prepare data", context: "a workflow step" }),
      hint: t`Calculates or combines text for later steps.`,
    },
  };
  return (kind) => words[kind] ?? { line: kind };
};

/** What a step that asks a Soul says under its name; `soul` is the Soul's, where it is known. */
export const useSoulLine = (): ((soul: string | undefined) => string) => {
  const { t } = useLingui();
  return (soul) => {
    const kind = soul ?? t({ message: "A Soul", context: "a workflow step" });
    const detail = t({
      message: "Writes a draft",
      context: "what a Soul does in a step",
    });
    return t`${kind} · ${detail}`;
  };
};

/** What an app's action does, as words, less the app's own name it starts with: "Mail send" of Mail is Send. */
export const actionOf = (app: string, action: string): string => {
  const own = `${app} `.toLowerCase();
  return action.toLowerCase().startsWith(own)
    ? humanized(action.slice(own.length))
    : action;
};

/**
 * A step's quiet line, never a name only its definition reads: the app it
 * acts in (`app`, else as the workflow calls it) and what it does there,
 * how long it waits, why it stops, else what such a step does.
 */
export const useStepLine = (): ((
  task: DiagramTask,
  app?: StepApp
) => string) => {
  const { t } = useLingui();
  const kindOf = useStepKindWords();
  const soulLine = useSoulLine();
  /** What acts, or what kind of step it is, and what it does. */
  const lineWith = (kind: string, detail: string) => t`${kind} · ${detail}`;
  return (task, app) => {
    if (isNamed(task)) {
      return t`Takes the first path that matches`;
    }
    const { line } = kindOf(task.kind);
    if (task.builtin === "teammate") {
      return soulLine(app?.name);
    }
    if (task.detail === null) {
      return app?.name ?? line;
    }
    switch (task.kind) {
      case "call": {
        const [holder = "", ...rest] = task.detail.split(" · ");
        const name = app?.name ?? humanized(holder);
        // "mail.send" of Mail: Send.
        const said = actionOf(name, humanized(rest.join(" ")));
        return said === "" ? name : lineWith(name, said);
      }
      case "wait": {
        const span = spanWords(task.detail);
        return span === undefined ? line : lineWith(line, span);
      }
      case "raise": {
        return lineWith(line, humanized(task.detail));
      }
      default: {
        return line;
      }
    }
  };
};

/** What a step does, under the pointer on its mark and to a screen reader. */
export const useStepHint = (): ((task: DiagramTask) => string | undefined) => {
  const kindOf = useStepKindWords();
  const lineOf = useStepLine();
  return (task) => (isNamed(task) ? lineOf(task) : kindOf(task.kind).hint);
};

/**
 * What a way of a step is called, on its row and as the list inside it. The
 * same while the language is, as the canvas draws every card again for new
 * words: asked of the compiler in words, which passes over a hook that calls
 * no other than Lingui's.
 */
const useScopeWords = (): ((scope: DiagramScope) => string) => {
  "use memo";
  const { t } = useLingui();
  const words = new Map<DiagramScope["kind"], string>([
    ["then", t`Yes`],
    ["else", t`No`],
    [
      "try",
      t({
        message: "Try",
        context: "a workflow step with a way when it fails",
      }),
    ],
    ["catch", t`When it fails`],
    ["each", t`For each item`],
  ]);
  return (scope) =>
    scope.kind === "then" && scope.name !== null
      ? scope.name
      : (words.get(scope.kind) ?? scope.kind);
};

/**
 * What a way of `task` is called: as `useScopeWords` says, but the way
 * none of its named cases takes reads "Otherwise", not "No", and the way
 * on from a loop (null) comes when it is done.
 */
export const useWayWords = (): ((
  task: DiagramTask,
  scope: DiagramScope | null
) => string) => {
  const { t } = useLingui();
  const scopeOf = useScopeWords();
  return (task, scope) => {
    if (scope === null) {
      return t`When done`;
    }
    return scope.kind === "else" &&
      task.scopes.some(({ kind, name }) => kind === "then" && name !== null)
      ? t`Otherwise`
      : scopeOf(scope);
  };
};
