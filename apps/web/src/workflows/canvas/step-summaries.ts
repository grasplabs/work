import { isRecord } from "@grasp-os/shared/json";
import { roleSchema } from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { i18n } from "@lingui/core";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";

import { formatList } from "../../format.ts";
import { humanized } from "../../humanized.ts";
import { conditionIn, covers } from "../conditions.ts";
import type { Condition, Rule, RuleOp, RuleValue } from "../conditions.ts";
import {
  documentOf,
  expressionOf,
  stepRecordAt,
  stepRecordsOf,
} from "../draft-document.ts";
import { neverRuns } from "../never-runs.ts";
import { preparedNames } from "../readable-data.ts";
import { dataOf, replyAliases, stepDataAt } from "../step-data.ts";
import type { StepData } from "../step-data.ts";
import type { Called } from "../test-calls.ts";
import { numberText } from "../typed-number.ts";
import { choiceOf, isOutcome } from "./canvas-layout.ts";
import { recordName, spanWords, stepTitle } from "./step-words.ts";

// What each step says of itself, in its own words, for its card on the
// canvas: what an AI or a person is asked, why it stops, what it waits for,
// and what a branch, a loop or a search reads, by the names its panel gives
// it (step-data.ts, conditions.ts). A step still as it was added says what
// to fill in, or what it does as it stands. Read from the draft, so only for those
// who build it: core's diagram holds none of it. What takes more than one
// short rule to say says nothing, and the card says what such a step does
// instead: never an expression.

/** `value` on one line, or nothing for one that isn't words. */
const wordsOf = (value: unknown): string | undefined => {
  const words =
    typeof value === "string" ? value.replaceAll(/\s+/gu, " ").trim() : "";
  return words === "" ? undefined : words;
};

/** The words of the expression `value` is, with no space round them; none where it isn't one. */
const readIn = (value: unknown): string | undefined =>
  expressionOf(value)?.trim();

/** Whether `value` is text with no words in it, as a step added by hand starts. */
const isBlank = (value: unknown): boolean =>
  typeof value === "string" && value.trim() === "";

/** Whether `value` is a list that never holds anything. */
const isNoList = (value: unknown): boolean =>
  (Array.isArray(value) && value.length === 0) ||
  /^\[\s*\]$/u.test(readIn(value) ?? "");

/** Data by its name, after the step it comes from: "Review the request · Urgent". */
const nameOf = ({ source, name, known }: StepData): string | undefined => {
  const from =
    source.kind === "step" ? [stepTitle(source.id, source.title)] : [];
  const own =
    name === undefined || known !== undefined ? [] : [humanized(name)];
  return wordsOf([...from, ...own].join(" · "));
};

/** Data by its own name alone; by its step's where it has none. */
const ownNameOf = (item: StepData): string | undefined =>
  item.name === undefined || item.known !== undefined
    ? nameOf(item)
    : wordsOf(humanized(item.name));

/** Data as a rule names it: by its own name, and after the step it comes from only where other `data` the rule may ask about has that name too. */
const ruleNameOf = (
  item: StepData,
  data: readonly StepData[]
): string | undefined => {
  const own = ownNameOf(item);
  const isShared = data.some(
    (other) => other.expression !== item.expression && ownNameOf(other) === own
  );
  return isShared ? nameOf(item) : own;
};

const signs = {
  is: "=",
  isNot: "≠",
  over: ">",
  atLeast: "≥",
  under: "<",
  atMost: "≤",
} as const;

/** What `op` asks of the data named `name`, against what it compares with, where it has a few words for it. */
const opWords = (op: RuleOp, name: string, against: string): string => {
  switch (op) {
    case "yes": {
      return name;
    }
    case "no": {
      return i18n._(msg`${name} is no`);
    }
    case "approved": {
      return i18n._(msg`${name} is approved`);
    }
    case "declined": {
      return i18n._(msg`${name} is declined`);
    }
    // In the rule editor's words (rule-editor.tsx `useOpWords`): "Plan is pro".
    case "is": {
      return i18n._(msg`${name} is ${against}`);
    }
    case "isNot": {
      return i18n._(msg`${name} is not ${against}`);
    }
    case "over":
    case "atLeast":
    case "under":
    case "atMost": {
      return `${name} ${signs[op]} ${against}`;
    }
    case "contains": {
      return i18n._(msg`${name} contains ${against}`);
    }
    case "notContains": {
      return i18n._(msg`${name} doesn't contain ${against}`);
    }
    case "filled": {
      return i18n._(msg`${name} is filled in`);
    }
    case "empty": {
      return i18n._(msg`${name} is empty`);
    }
    case "answered": {
      return i18n._(msg`${name} came in time`);
    }
    case "unanswered": {
      return i18n._(msg`${name} didn't come in time`);
    }
    default: {
      return op satisfies never;
    }
  }
};

/** A value a rule compares with, as the page's language writes it. */
const heldWords = (value: RuleValue | undefined): string =>
  typeof value === "number" ? numberText(value, i18n.locale) : String(value);

/** What `op` asks of text it compares with none: whether there is any. */
const blankOp = (op: RuleOp): RuleOp => {
  if (op === "is") {
    return "empty";
  }
  return op === "isNot" ? "filled" : op;
};

/** A rule in a few words, where it has them: what it compares with a value, or other data by its name; `data` is all it may ask about. */
const ruleWords = (
  { read, pair }: Rule,
  data: readonly StepData[]
): string | undefined => {
  const asks = pair ?? read;
  const name = asks === undefined ? undefined : ruleNameOf(asks.item, data);
  const against =
    pair === undefined ? heldWords(read?.value) : ruleNameOf(pair.other, data);
  return asks === undefined || name === undefined || against === undefined
    ? undefined
    : opWords(against === "" ? blankOp(asks.op) : asks.op, name, against);
};

/** What `rule` asks of its data, without naming that, by its sign: "≤ 30", "= 45". */
const boundWords = ({ read }: Rule): string => {
  if (read === undefined) {
    return "";
  }
  const held = heldWords(read.value);
  return read.op === "is" || read.op === "isNot"
    ? `${signs[read.op]} ${held}`
    : opWords(read.op, "", held).trim();
};

/** That no run takes the path of `rule`, as one of the rules asked `before` it takes every run it would: "≤ 30 never runs after ≤ 45". */
const coveredWords = (
  rule: Rule,
  before: readonly Rule[]
): string | undefined => {
  const by = before.find((each) => covers(each, rule));
  if (by === undefined) {
    return undefined;
  }
  const [own, earlier] = [boundWords(rule), boundWords(by)];
  return i18n._(msg`${own} never runs after ${earlier}`);
};

/** What a branch goes by, which asks `asked`: its one rule, or the way it always takes. */
const branchWords = (
  { condition, case: path }: Readonly<Record<string, unknown>>,
  asked: Condition | undefined,
  /** All its rules may ask about. */
  data: readonly StepData[]
): string | undefined => {
  const expression = readIn(condition) ?? "";
  const rules = asked?.rules;
  const [rule, ...more] = rules ?? [];
  const words =
    rule === undefined || more.length > 0 ? undefined : ruleWords(rule, data);
  if (path !== undefined) {
    if (expression === "false") {
      return i18n._(msg`Never takes this path`);
    }
    // One no card has words for is said to be there all the same.
    const count = rules?.length ?? 1;
    return count === 0
      ? i18n._(msg`Always takes this path`)
      : (words ??
          i18n._(
            asked?.join === "any"
              ? msg`${plural(count, { one: "# rule", other: "Any of # rules" })}`
              : msg`${plural(count, { one: "# rule", other: "All # rules" })}`
          ));
  }
  if (expression === "true") {
    return i18n._(msg`Always takes Yes`);
  }
  if (expression === "false") {
    return i18n._(msg`Always takes No`);
  }
  return words;
};

/** Those with a role, who may each answer for all of them. */
const roleWords = {
  admin: msg`Admins`,
  builder: msg`Builders`,
  user: msg`Users`,
} as const satisfies Record<Role, MessageDescriptor>;

/** Whom `recipients` ask, where that is roles alone: anyone else's name, or a formula, the draft doesn't say. */
const rolesIn = (recipients: unknown, words: I18n): string | undefined => {
  if (!Array.isArray(recipients) || recipients.length === 0) {
    return undefined;
  }
  const roles = new Set(
    recipients.map((each: unknown) =>
      typeof each === "string" && each.startsWith("role:")
        ? roleSchema.safeParse(each.slice("role:".length)).data
        : undefined
    )
  );
  return roles.has(undefined)
    ? undefined
    : formatList(
        roleSchema.options
          .filter((role) => roles.has(role))
          .map((role) => words._(roleWords[role]))
      );
};

/**
 * Who decides each step of `source` that asks for approval, and for how long
 * it waits for them ("Admins · 1 day"), by its ID: a card's second line,
 * under its question. None where the draft alone doesn't name them, or where
 * the step never runs, which its card says instead. In the language of `words`.
 */
export const stepDeciders = (
  source: string,
  words: I18n
): ReadonlyMap<string, string> => {
  let document: ReturnType<typeof documentOf>;
  try {
    document = documentOf(source);
  } catch {
    return new Map();
  }
  const deciders = new Map(
    stepRecordsOf(document).flatMap(({ id, type, recipients, timeout }) => {
      const who = type === "decide" ? rolesIn(recipients, words) : undefined;
      if (who === undefined) {
        return [];
      }
      const time = typeof timeout === "string" ? spanWords(timeout) : undefined;
      return [[String(id), time === undefined ? who : `${who} · ${time}`]];
    })
  );
  // Most drafts ask nobody: only one that does is read for what never runs.
  if (deciders.size > 0) {
    for (const id of neverRuns(document).keys()) {
      deciders.delete(id);
    }
  }
  return deciders;
};

/** The longest text a card quotes. */
const QUOTED = 60;

/** What an outcome called `name` gives back, by the first short text among it that its name doesn't say: quoted, as nothing is done with it here. */
const givenBack = (result: unknown, name: string): string | undefined => {
  const values = isRecord(result) ? Object.values(result) : [result];
  const text = values
    .map((value) => wordsOf(value))
    .find(
      (words) => words !== undefined && words !== name && words.length <= QUOTED
    );
  return text === undefined ? undefined : i18n._(msg`“${text}”`);
};

/** What the steps of a draft say of themselves. */
export interface StepSummaries {
  /** Each step's own words, by its ID. */
  summaries: ReadonlyMap<string, string>;
  /** The paths no run takes, as one before them takes all theirs: their words say so. */
  covered: ReadonlySet<string>;
}

/** What each step of `diagram` says of itself in `source`; `called` says what its calls answer. */
export const stepSummaries = (
  source: string,
  diagram: WorkflowDiagram,
  called?: Called
): StepSummaries => {
  const summaries = new Map<string, string>();
  const covered = new Set<string>();
  let document: ReturnType<typeof documentOf>;
  try {
    document = documentOf(source);
  } catch {
    return { summaries, covered };
  }
  /** What `value` reads where step `id` stands, or its own words; `blank` says what to add where it has none. */
  const readOf = (
    id: string,
    value: unknown,
    blank?: MessageDescriptor
  ): string | undefined => {
    if (blank !== undefined && isBlank(value)) {
      return i18n._(blank);
    }
    const expression = readIn(value);
    if (expression === undefined) {
      return wordsOf(value);
    }
    const item = dataOf(stepDataAt(document, id, false, called), expression);
    return item === undefined ? undefined : nameOf(item);
  };
  /** What step `id` prepares: each value by its name, or the one it is. */
  const preparedWords = (id: string, value: unknown): string | undefined => {
    const names = preparedNames(value);
    if (names === undefined) {
      return readOf(id, value);
    }
    return names.length === 0
      ? i18n._(msg`Add what to prepare`)
      : formatList(names.map(humanized));
  };
  /** How long it waits, where that is until a moment: a set time is on the card already. */
  const waitWords = (id: string, value: unknown): string | undefined => {
    const until = readIn(value);
    if (until === "") {
      return i18n._(msg`Choose a date`);
    }
    const date = until === undefined ? undefined : readOf(id, value);
    return date === undefined ? undefined : i18n._(msg`Until ${date}`);
  };
  /** What a call asks the Brain, or a Soul. */
  const askedWords = (
    id: string,
    { args, brain, teammate }: Readonly<Record<string, unknown>>
  ): string | undefined => {
    if (!isRecord(args) || readIn(args) !== undefined) {
      return undefined;
    }
    if (teammate !== undefined) {
      return readOf(id, args.task ?? "", msg`Add what to write`);
    }
    return brain === undefined
      ? undefined
      : readOf(id, args.question, msg`Add a search question`);
  };
  /** The rules of the paths before each later path of a choice that are one rule alone, by its ID. */
  const passed = new Map<string, readonly Rule[]>();
  /** What the branch `task`, `step` in the draft, goes by, past the paths before it. */
  const ruleOfBranch = (
    task: DiagramTask,
    step: Readonly<Record<string, unknown>>
  ): string | undefined => {
    const data = stepDataAt(document, task.id, false, called);
    const asked = conditionIn(readIn(step.condition) ?? "", data);
    const before = passed.get(task.id) ?? [];
    const alone = asked?.rules.length === 1 ? asked.rules : [];
    const [, next] = choiceOf(task);
    if (next !== undefined) {
      passed.set(next.id, [...before, ...alone]);
    }
    const [never] = alone.map((rule) => coveredWords(rule, before));
    if (never !== undefined) {
      covered.add(task.id);
    }
    return never ?? branchWords(step, asked, data);
  };
  const readList = (id: string, items: unknown): string | undefined =>
    isNoList(items) ? i18n._(msg`Choose a list`) : readOf(id, items);
  const repeatWords = (id: string, value: unknown): string | undefined => {
    const until = readIn(value) ?? "";
    if (until === "true") {
      return i18n._(msg`Runs once`);
    }
    const data = stepDataAt(document, id, "collect", called);
    const rules = conditionIn(until, data)?.rules;
    const [rule] = rules ?? [];
    const condition =
      rule !== undefined && rules?.length === 1
        ? ruleWords(rule, data)
        : undefined;
    return condition === undefined
      ? undefined
      : i18n._(msg`Until ${condition}`);
  };
  const sayOf = (task: DiagramTask, isLast: boolean): string | undefined => {
    const { id } = task;
    const step = stepRecordAt(document, task.pointer);
    // An earlier drawing's pointer may name another step by now.
    if (step?.id !== id) {
      return undefined;
    }
    switch (step.type) {
      case "generate": {
        return readOf(id, step.instructions, msg`Add instructions`);
      }
      case "decide": {
        return readOf(id, step.prompt, msg`Add a question`);
      }
      case "end": {
        return isLast ? givenBack(step.result, recordName(step)) : undefined;
      }
      case "raise": {
        return isRecord(step.error) ? wordsOf(step.error.message) : undefined;
      }
      case "value": {
        return preparedWords(id, step.value);
      }
      case "wait": {
        return waitWords(id, step.until);
      }
      case "waitForEvent": {
        return typeof step.events === "string" &&
          replyAliases(document).includes(step.events)
          ? i18n._(msg`Until someone replies`)
          : undefined;
      }
      case "if": {
        return ruleOfBranch(task, step);
      }
      case "repeat": {
        return repeatWords(id, step.until);
      }
      case "forEach": {
        return readList(id, step.items);
      }
      case "call": {
        return askedWords(id, step);
      }
      default: {
        return undefined;
      }
    }
  };
  const never = neverRuns(document);
  /** That it never runs, before anything it does. */
  const strandedOf = ({ id }: DiagramTask): string | undefined => {
    const by = never.get(id);
    if (by === undefined) {
      return undefined;
    }
    const stop = recordName(by);
    return i18n._(msg`Never runs after “${stop}”`);
  };
  const read = (tasks: readonly DiagramTask[], isLast = false) => {
    for (const task of tasks) {
      const said = strandedOf(task) ?? sayOf(task, isLast);
      if (said !== undefined) {
        summaries.set(task.id, said);
      }
      for (const scope of task.scopes) {
        read(scope.tasks, isOutcome(task, scope.tasks));
      }
    }
  };
  read(diagram.tasks);
  return { summaries, covered };
};
