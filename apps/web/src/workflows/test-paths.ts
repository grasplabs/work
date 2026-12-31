import { isRecord } from "@grasp-os/shared/json";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";

import { choiceOf } from "./canvas/canvas-layout.ts";
import { pathName, stepName } from "./canvas/step-words.ts";
import { choicesOf, conditionIn } from "./conditions.ts";
import type { RuleOp } from "./conditions.ts";
import { stepRecordAt } from "./draft-document.ts";
import { draftOf, sampleOf } from "./sample-values.ts";
import type { SampleDraft } from "./sample-values.ts";
import { stepDataAt } from "./step-data.ts";
import type { StepData } from "./step-data.ts";
import type { ApprovalAnswer, TestDrafts, TestPart } from "./test-samples.ts";

// Which way a draft's test goes, as far as its samples decide it: the
// steps every test reaches, and the samples that send the next one another
// way. Read from the draft's own rules (conditions.ts), so never a guess:
// a rule that doesn't read as one, or compares with other data, gives none.

/** Whether every run that isn't stopped before it reaches `task`: no rule, loop or failure decides it. */
export const isCertain = (
  tasks: readonly DiagramTask[],
  { pointer, guarded }: DiagramTask
): boolean =>
  !guarded &&
  tasks.every(
    (outer) =>
      !pointer.startsWith(`${outer.pointer}/`) ||
      (!outer.guarded && pointer.startsWith(`${outer.pointer}/try/`))
  );

/** The rules that ask on which side of a number another is. */
const bounds: Readonly<
  Partial<Record<RuleOp, (held: number, value: number) => boolean>>
> = {
  over: (held, value) => held > value,
  atLeast: (held, value) => held >= value,
  under: (held, value) => held < value,
  atMost: (held, value) => held <= value,
};

/** The rule that holds where another of these doesn't. */
const opposites = {
  over: "atMost",
  atLeast: "under",
  under: "atLeast",
  atMost: "over",
} as const;

/** What a sample is changed to, in a rule's own terms: on which side of a number, or the very value. */
export interface Turned {
  /** The field's name; none for a step's whole answer. */
  name: string | undefined;
  is: keyof typeof opposites | "value";
  value: unknown;
}

const isBound = (op: RuleOp): op is keyof typeof opposites =>
  Object.hasOwn(opposites, op);

/** Whether `held` passes a rule of `op` with `value`; none for a rule that asks something else. */
const passes = (
  op: RuleOp,
  held: unknown,
  value: unknown
): boolean | undefined => {
  if (typeof held === "boolean") {
    return op === "yes" || op === "no" ? held === (op === "yes") : undefined;
  }
  if (op === "is" || op === "isNot") {
    return (held === value) === (op === "is");
  }
  if (typeof held !== "number" || typeof value !== "number") {
    return undefined;
  }
  return bounds[op]?.(held, value);
};

/** Values that may turn the answer to a rule on `item`, which compares with `value`. */
const triesFor = (
  item: StepData,
  held: unknown,
  value: unknown
): readonly unknown[] => {
  if (typeof held === "boolean") {
    return [!held];
  }
  return typeof value === "number"
    ? [value, value + 1, value - 1]
    : [value, ...choicesOf(item)];
};

/** What is typed for `part`, `draft`, with `next` in its field `name`, or whole without one; none where its fields don't take that. */
const withValue = (
  { shape }: TestPart,
  draft: SampleDraft,
  name: string | undefined,
  next: unknown
): SampleDraft | undefined => {
  let changed = name === undefined ? draftOf(shape, next) : undefined;
  if (
    name !== undefined &&
    shape.kind === "group" &&
    typeof draft === "object" &&
    draft.kind === "group"
  ) {
    const field = shape.fields.find((each) => each.name === name);
    const held = field === undefined ? undefined : draftOf(field.shape, next);
    changed =
      held === undefined
        ? undefined
        : { kind: "group", fields: { ...draft.fields, [name]: held } };
  }
  return changed !== undefined && sampleOf(shape, changed).ok
    ? changed
    : undefined;
};

/** The way a branch goes with the samples now, and the samples that turn it. */
export interface Turn {
  /**
   * What the sample holds, and whether the rule does with that: its Yes, or
   * its No. `path` is the name of the way where its ways have names of their
   * own: null for the one none of its rules leads to.
   */
  from: { value: unknown; holds: boolean; path?: string | null };
  to: Turned;
  /** What the field `to` names holds in `drafts`. */
  sample: unknown;
  drafts: TestDrafts;
}

/** The one rule `task`, an `if`, asks, and the sample it asks about; none where it asks more, or compares with other data. */
const ruleAt = (
  source: string,
  task: DiagramTask,
  parts: readonly TestPart[]
) => {
  const condition = stepRecordAt(source, task.pointer)?.condition;
  const text = isRecord(condition) ? condition.$expr : undefined;
  const rules =
    typeof text === "string"
      ? conditionIn(text, stepDataAt(source, task.id))?.rules
      : undefined;
  const read = rules?.length === 1 ? rules[0]?.read : undefined;
  const from = read?.item.source;
  const part = parts.find(({ kind, step }) =>
    from?.kind === "step"
      ? kind === "ai" && step?.id === from.id
      : kind === "start" && from?.kind === "args"
  );
  return read === undefined || part === undefined ? undefined : { read, part };
};

/** What `drafts` hold in field `name` of `part`, or whole without one; none while that can't be sent. */
const heldIn = (
  { key, shape }: TestPart,
  drafts: TestDrafts,
  name: string | undefined
): { value: unknown } | undefined => {
  const draft = drafts[key];
  const now = draft === undefined ? undefined : sampleOf(shape, draft);
  if (now?.ok !== true) {
    return undefined;
  }
  if (name === undefined) {
    return { value: now.value };
  }
  return isRecord(now.value) && Object.hasOwn(now.value, name)
    ? { value: now.value[name] }
    : undefined;
};

/**
 * `drafts` with one sample changed so that `task`, a choice between named
 * paths of one rule each, takes the path after the one it takes now, or
 * another where no one sample leads there; none while the samples leave open
 * which it takes.
 */
const turnedChoice = (
  source: string,
  task: DiagramTask,
  parts: readonly TestPart[],
  drafts: TestDrafts
): Turn | undefined => {
  const choice = choiceOf(task);
  const rules = choice.flatMap((each) => ruleAt(source, each, parts) ?? []);
  const [first] = rules;
  if (first === undefined || rules.length < choice.length) {
    return undefined;
  }
  /** The place of the path `given` leads to, past the last rule's for the one none does. */
  const pathWith = (given: TestDrafts): number | undefined => {
    for (const [index, { read, part }] of rules.entries()) {
      const held = heldIn(part, given, read.item.name);
      const passed =
        held === undefined
          ? undefined
          : passes(read.op, held.value, read.value);
      if (passed !== false) {
        return passed === undefined ? undefined : index;
      }
    }
    return rules.length;
  };
  const now = pathWith(drafts);
  if (now === undefined) {
    return undefined;
  }
  const others = rules.flatMap(({ read: { item, value }, part }) => {
    const held = heldIn(part, drafts, item.name);
    const draft = drafts[part.key];
    return held === undefined || draft === undefined
      ? []
      : triesFor(item, held.value, value).flatMap((next) => {
          const changed = withValue(part, draft, item.name, next);
          if (changed === undefined) {
            return [];
          }
          const turned = { ...drafts, [part.key]: changed };
          const path = pathWith(turned);
          return path === undefined || path === now
            ? []
            : [{ path, name: item.name, value: next, drafts: turned }];
        });
  });
  const count = rules.length + 1;
  const [other] = others.toSorted(
    (one, two) =>
      ((one.path - now + count) % count) - ((two.path - now + count) % count)
  );
  // One value says why only where every rule asks about it.
  const isOne = rules.every(
    ({ read, part }) =>
      part.key === first.part.key && read.item.name === first.read.item.name
  );
  const taken = choice[now];
  return other === undefined
    ? undefined
    : {
        from: {
          value: isOne
            ? heldIn(first.part, drafts, first.read.item.name)?.value
            : undefined,
          holds: now === 0,
          path: taken === undefined ? null : pathName(taken),
        },
        to: { name: other.name, is: "value", value: other.value },
        sample: other.value,
        drafts: other.drafts,
      };
};

/** `drafts` with the one sample that `task`, an `if` of one rule, asks about changed so it goes its other way. */
const turnedAt = (
  source: string,
  task: DiagramTask,
  parts: readonly TestPart[],
  drafts: TestDrafts
): Turn | undefined => {
  if (pathName(task) !== null) {
    return turnedChoice(source, task, parts, drafts);
  }
  const rule = ruleAt(source, task, parts);
  if (rule === undefined) {
    return undefined;
  }
  const { part } = rule;
  const { item, op, value } = rule.read;
  const { name } = item;
  const held = heldIn(part, drafts, name);
  const draft = drafts[part.key];
  const passed = held === undefined ? undefined : passes(op, held.value, value);
  if (held === undefined || draft === undefined || passed === undefined) {
    return undefined;
  }
  for (const next of triesFor(item, held.value, value)) {
    const changed =
      passes(op, next, value) === !passed
        ? withValue(part, draft, name, next)
        : undefined;
    if (changed !== undefined) {
      return {
        from: { value: held.value, holds: passed },
        drafts: { ...drafts, [part.key]: changed },
        to: isBound(op)
          ? { name, is: passed ? opposites[op] : op, value }
          : { name, is: "value", value: next },
        sample: next,
      };
    }
  }
  return undefined;
};

/** The first branch every run comes to that one sample decides. */
export interface Branch {
  /** Its step's name. */
  step: string;
  /** The part of the test that sample is of. */
  key: string;
  /** The sample's field; none for a step's whole answer. */
  name: string | undefined;
  /** Whether a step's sample answer decides it, not what the test starts with. */
  answered: boolean;
  /** The way it goes now, and its other; none while that sample can't be sent. */
  turn: Turn | undefined;
}

/** The first `if` every run comes to whose one rule asks about one sample of `parts`, and that rule. */
const firstRule = (
  source: string,
  tasks: readonly DiagramTask[],
  parts: readonly TestPart[]
):
  | ({ task: DiagramTask } & NonNullable<ReturnType<typeof ruleAt>>)
  | undefined => {
  for (const task of tasks) {
    const rule =
      task.kind === "if" && isCertain(tasks, task)
        ? ruleAt(source, task, parts)
        : undefined;
    if (rule !== undefined) {
      return { task, ...rule };
    }
  }
  return undefined;
};

/** The first branch of `source` that one sample of `parts` decides, whatever that sample holds now. */
export const branchOf = (
  source: string,
  tasks: readonly DiagramTask[],
  parts: readonly TestPart[],
  drafts: TestDrafts
): Branch | undefined => {
  const first = firstRule(source, tasks, parts);
  return first === undefined
    ? undefined
    : {
        step: stepName(first.task),
        key: first.part.key,
        name: first.read.item.name,
        answered: first.part.kind === "ai",
        turn: turnedAt(source, first.task, parts, drafts),
      };
};

/**
 * `drafts`, examples nobody changed yet, sent the other way at the first
 * branch where theirs has no steps and the other does: a first test shows
 * what the draft does, not only that it skips it.
 */
export const showingSteps = (
  source: string,
  tasks: readonly DiagramTask[],
  parts: readonly TestPart[],
  drafts: TestDrafts
): TestDrafts => {
  const first = firstRule(source, tasks, parts);
  const turn =
    first === undefined
      ? undefined
      : turnedAt(source, first.task, parts, drafts);
  // Named paths each say what they are for: the first is as good as any.
  if (first === undefined || turn === undefined || "path" in turn.from) {
    return drafts;
  }
  const { pointer } = first.task;
  const hasSteps = (yes: boolean): boolean =>
    tasks.some((task) =>
      task.pointer.startsWith(`${pointer}/${yes ? "then" : "else"}/`)
    );
  const { holds } = turn.from;
  return !hasSteps(holds) && hasSteps(!holds) ? turn.drafts : drafts;
};

/** Another way for the next test: the approval's other answer, or a branch's other path. */
export type OtherWay = { drafts: TestDrafts } & (
  | { way: ApprovalAnswer }
  | ({ way: "path" } & Pick<Turn, "to">)
);

/**
 * The next way worth seeing after a test on `drafts` that used `used`: the
 * last approval it reached declined, then answered by nobody in time, then
 * the other path of the first branch every run comes to, and round again.
 */
export const otherWay = ({
  source,
  tasks,
  parts,
  used,
  drafts,
}: {
  source: string;
  tasks: readonly DiagramTask[];
  parts: readonly TestPart[];
  used: readonly TestPart[];
  drafts: TestDrafts;
}): OtherWay | undefined => {
  const key = used.findLast(({ kind }) => kind === "approval")?.key;
  const draft = key === undefined ? undefined : drafts[key];
  const answered = (answer: ApprovalAnswer): TestDrafts =>
    key !== undefined && typeof draft === "object" && draft.kind === "group"
      ? {
          ...drafts,
          [key]: { kind: "group", fields: { ...draft.fields, answer } },
        }
      : drafts;
  const answer =
    typeof draft === "object" && draft.kind === "group"
      ? draft.fields.answer
      : undefined;
  if (answer === "approved") {
    return { way: "declined", drafts: answered("declined") };
  }
  if (answer === "declined") {
    return { way: "unanswered", drafts: answered("unanswered") };
  }
  const turned = tasks
    .filter((task) => task.kind === "if" && isCertain(tasks, task))
    .map((task) => turnedAt(source, task, parts, answered("approved")))
    .find((next) => next !== undefined);
  if (turned !== undefined) {
    return { way: "path", to: turned.to, drafts: turned.drafts };
  }
  return answer === undefined
    ? undefined
    : { way: "approved", drafts: answered("approved") };
};
