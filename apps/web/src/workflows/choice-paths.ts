import { isRecord } from "@grasp-os/shared/json";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { numbered, recordName } from "./canvas/step-words.ts";
import {
  StepEditError,
  allSteps,
  documentOf,
  newStepId,
  own,
  pointerOf,
  sourceOf,
  stepAt,
  stepIdsOf,
  stepsIn,
} from "./draft-document.ts";
import type { JsonRecord } from "./draft-document.ts";
import { dropLastUses } from "./step-bindings.ts";

// The named paths of a choice, each an `if` in the `else` of the one before it.

/**
 * What the canvas opens the first path of choice `id` by: that path is the
 * choice's own step, which `id` opens as a whole. No step's ID, which holds
 * only letters and digits (as `START_ID`). What is asked of a delete takes it
 * for a step's ID: the path alone, its choice staying.
 */
export const firstPathOf = (id: string): string => `${id}/path`;

/**
 * The next rule of the choice between named paths `step` is of, if any: alone
 * in the `else` of a branch with a named path, one too, and with no `if` of
 * its own (canvas-layout.ts `choiceOf`).
 */
const nextRuleOf = (step: JsonRecord): JsonRecord | undefined => {
  const no = own(step, "else");
  const next: unknown = Array.isArray(no) ? no[0] : undefined;
  return step.type === "if" &&
    step.case !== undefined &&
    Array.isArray(no) &&
    no.length === 1 &&
    isRecord(next) &&
    next.type === "if" &&
    next.case !== undefined &&
    next.if === undefined
    ? next
    : undefined;
};

/** Whether a named path comes after the one `step` is the rule of. */
export const hasNextPath = (step: Readonly<JsonRecord>): boolean =>
  nextRuleOf(step) !== undefined;

/** Whether step `id` is a later rule of a choice between named paths, drawn on its path's row. */
export const isLaterRule = (document: JsonRecord, id: unknown): boolean =>
  allSteps(document).some((step) => {
    const next = nextRuleOf(step);
    return next !== undefined && next.id === id;
  });

/** The first step of the choice between named paths whose later rule step `id` is, which holds its title: none for any other step. */
export const firstRuleOf = (
  document: JsonRecord,
  id: unknown
): JsonRecord | undefined => {
  const before = allSteps(document).find((step) => nextRuleOf(step)?.id === id);
  return before === undefined
    ? undefined
    : (firstRuleOf(document, before.id) ?? before);
};

/** The steps that go as what `open` opens of `step` is deleted: it and all it holds; of a path of a choice, its own alone, as the paths after it stay. */
export const goingWith = (
  document: JsonRecord,
  step: JsonRecord,
  open: unknown = step.id
): JsonRecord[] =>
  open !== step.id || isLaterRule(document, step.id)
    ? stepsIn([{ ...step, else: [] }]).map((each) =>
        each.id === step.id ? step : each
      )
    : stepsIn([step]);

/** The rules of the choice between named paths that `step` opens, in the order a run asks them: itself, then each later one. */
const rulesFrom = (step: JsonRecord): JsonRecord[] => {
  const next = nextRuleOf(step);
  return next === undefined ? [step] : [step, ...rulesFrom(next)];
};

/**
 * `source` with a new path right before the Otherwise of the choice step `id`
 * opens, and the ID of its rule. No run takes it until its builder gives it a
 * rule, so every run goes as it did. A branch between Yes and No becomes a
 * choice between named paths: its Yes the first, its No the Otherwise, under
 * the name it had.
 */
export const addPath = (
  source: string,
  id: string,
  i18n: I18n
): { source: string; id: string } => {
  const document = documentOf(source);
  const { step } = stepAt(document, pointerOf(source, id));
  if (step.type !== "if") {
    throw new StepEditError(`${id} has no paths.`);
  }
  if (step.case === undefined) {
    // With no title it would be called as its first path is.
    step.title = recordName(step);
    step.case = i18n._(msg`Yes`);
  }
  const rules = rulesFrom(step);
  const last = rules.at(-1) ?? step;
  const path = i18n._(
    msg({ message: "Path", context: "one of the ways a workflow may go" })
  );
  const names = new Set([
    ...allSteps(document).flatMap((each) =>
      typeof each.case === "string"
        ? [recordName(each), each.case]
        : [recordName(each)]
    ),
    // Numbered by its place: after two paths comes Path 3, whatever they are called.
    ...rules.slice(1).map((_rule, index) => `${path} ${String(index + 2)}`),
  ]);
  const made = newStepId("path", stepIdsOf(document));
  last.else = [
    {
      id: made,
      type: "if",
      case: numbered(path, names),
      condition: { $expr: "false" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
      else: own(last, "else") ?? [],
    },
  ];
  return { source: sourceOf(document), id: made };
};

/** The path of rule `step` under the ID, the title and the `if` of `holder`. */
const heldAs = (step: JsonRecord, holder: JsonRecord): JsonRecord => {
  const { id: _id, title: _title, if: _if, ...path } = step;
  const { id, title, if: guard } = holder;
  return { id, title, if: guard, ...path };
};

/**
 * `source` with path `from` of the choice step `id` opens moved to be path
 * `to`, both counted from 0 without the Otherwise, which stays last. A path
 * goes with its name, its rule and its steps. The choice's own ID, title and
 * `if` stay on its first rule, so a path that becomes the first trades them
 * with the one that was.
 */
export const movePath = (
  source: string,
  id: string,
  from: number,
  to: number
): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointerOf(source, id));
  if (step.case === undefined || isLaterRule(document, id)) {
    throw new StepEditError(`${id} opens no choice between named paths.`);
  }
  const rules = rulesFrom(step);
  const moved = rules[from];
  if (moved === undefined || rules[to] === undefined) {
    throw new StepEditError("The paths changed since they were shown.");
  }
  if (from === to) {
    return source;
  }
  const order = rules.toSpliced(from, 1).toSpliced(to, 0, moved);
  const [first = step] = order;
  let no = own(rules.at(-1) ?? step, "else");
  let opens = step;
  for (const rule of order.toReversed()) {
    let path = rule;
    if (rule === first) {
      path = heldAs(rule, step);
    } else if (rule === step) {
      path = heldAs(rule, first);
    }
    opens = { ...path, else: no };
    no = [opens];
  }
  list[index] = opens;
  return sourceOf(document);
};

/**
 * `source` without the first path of the choice step `id` opens, its steps and
 * what was declared for them alone. The path after it becomes the first, under
 * the choice's own ID, title and `if`; the others and the Otherwise stay.
 * Refused where no path comes after it: a choice keeps one.
 */
export const deleteFirstPath = (source: string, id: string): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointerOf(source, id));
  const next = nextRuleOf(step);
  if (next === undefined || isLaterRule(document, id)) {
    throw new StepEditError(`${id} opens no choice between several paths.`);
  }
  const removed = goingWith(document, step, firstPathOf(id));
  list[index] = heldAs(next, step);
  dropLastUses(document, removed);
  return sourceOf(document);
};
