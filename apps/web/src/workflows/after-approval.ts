import { isRecord } from "@grasp-os/shared/json";
import { loopRoot } from "@grasp-os/workflow-schema/format";

import {
  allSteps,
  childOf,
  documentOf,
  listsIn,
  own,
  ownFields,
  pointerOf,
  sourceOf,
  stepAt,
  stepsIn,
} from "./draft-document.ts";
import type { JsonRecord } from "./draft-document.ts";
import { raisedCode } from "./error-codes.ts";
import {
  expressionShape,
  isExpressionNode,
  mentions,
  parsedExpression,
  rootReads,
} from "./expression-reads.ts";
import type { RootRead } from "./expression-reads.ts";
import { readersWhere } from "./step-readers.ts";

// How a rule asks what came of an approval, and what follows an approval or a
// branch: what of it runs whatever the answer is.

/** What a rule may ask of a person's answer. */
const answers = ["approved", "declined", "unanswered", "answered"] as const;

export type Answer = (typeof answers)[number];

/** A person's answer, read only once it is known to have come. */
const answering =
  (not: string, said: string) =>
  (id: string, link: string): string[] => {
    const yes = `${not}${id}.approved`;
    const exact = `${id}.approved === ${said}`;
    return [
      ...[yes, exact].map(
        (answer) => `${id}${link}timedOut === false && ${answer}`
      ),
      // Of a skipped step, `!` holds and what is read after it fails.
      ...(link === "."
        ? [yes, exact].map((answer) => `!${id}.timedOut && ${answer}`)
        : []),
      `${id}${link}approved === ${said}`,
      // Alone, `!` also holds for an answer that never came: not declined.
      ...(not === "" ? [`${id}${link}approved`] : []),
    ];
  };

/**
 * Each way a rule asks what came of step `id`, the one this page writes
 * first; `link` reads a step its own condition may skip (`?.`), and then
 * none reads it without, which fails where it was skipped.
 */
export const answerWays: Record<
  Answer,
  (id: string, link: string) => string[]
> = {
  approved: answering("", "true"),
  declined: answering("!", "false"),
  unanswered: (id, link) => [
    `${id}${link}timedOut`,
    `${id}${link}timedOut === true`,
  ],
  answered: (id, link) => [
    `${id}${link}timedOut === false`,
    ...(link === "." ? [`!${id}.timedOut`] : []),
  ],
};

/** That what came of `step`, which asks for approval, is `answer`. */
export const answerText = (step: JsonRecord, answer: Answer): string => {
  // A step its own condition skips is null, and approves nothing.
  const link = step.if === undefined ? "." : "?.";
  const [text = ""] = answerWays[answer](String(step.id), link);
  return text;
};

/** That `step`, which asks for approval, was approved in time. */
export const approvedText = (step: JsonRecord): string =>
  answerText(step, "approved");

/** What a builder saw before moving steps: which follow, and where they would go. */
export interface Seen {
  readonly steps: readonly string[];
  /** The step they follow, as far as it decides when they would run. */
  readonly target: string;
}

/** What runs right after a step, and what keeps it there. */
export interface Following {
  /** The steps after it in its own list, by ID, in order. */
  readonly steps: readonly {
    readonly id: string;
    readonly title: string | undefined;
    /** Whether it never runs on a yes and without one alike: by its own rule, or as what runs before it ended the run for one of them. */
    readonly ruled: boolean;
  }[];
  /** Whether a branch that reads whether it was approved follows, here or past what holds it: one on the comment, or on whether anyone answered, isn't one. */
  readonly branched: boolean;
  /** Whether steps past the branches and loops that hold it run on a yes and without one alike. */
  readonly goesOn: boolean;
  /** The branch on a yes right after a step that asks for approval, by ID, if one is there: what follows goes under it, never it under another. */
  readonly into: string | undefined;
  /** Whether what follows, past `into`, may go under Yes: all of it runs whatever the result says, and nothing outside reads it. */
  readonly movable: boolean;
  /** What reads their results from outside them, by ID, or `workflowResult`: they can't move under a way, which may not run. */
  readonly readers: readonly string[];
  /** The calls that change something and that no answer to a step that asks for approval holds back, by ID (`unheldOf`): none for any other step. */
  readonly unheld: readonly string[];
  readonly seen: Seen;
}

/** What may come of asking for approval: a yes, a no, or nobody in time. */
type Outcome = "yes" | "no" | "unanswered";

const everyOutcome: readonly Outcome[] = ["yes", "no", "unanswered"];

const outcomesOf: Record<Answer, readonly Outcome[]> = {
  approved: ["yes"],
  declined: ["no"],
  unanswered: ["unanswered"],
  answered: ["yes", "no"],
};

/** The outcomes of step `id` that `text` holds for, where it is one of the ways one is asked for; none where it says anything else. */
const askedFor = (text: string, id: string): readonly Outcome[] | undefined => {
  const shape = expressionShape(text);
  const answer = answers.find((each) =>
    [".", "?."]
      .flatMap((link) => answerWays[each](id, link))
      .some((way) => expressionShape(way) === shape)
  );
  return answer === undefined ? undefined : outcomesOf[answer];
};

/** The parts of `text` that must all hold: itself, where it joins none with "and". */
const partsOf = (text: string): string[] => {
  const node = parsedExpression(text)?.node;
  return node?.type === "LogicalExpression" &&
    node.operator === "&&" &&
    isExpressionNode(node.left) &&
    isExpressionNode(node.right)
    ? [node.left, node.right].flatMap(({ start, end }) =>
        partsOf(text.slice(start, end))
      )
    : [text];
};

/**
 * Of `from`, the outcomes of step `id` after which `condition` may come out
 * as `holds`. Only the ways a rule asks for an answer tell them apart, alone
 * or as one of the things that must all hold: with anything else, such as a
 * comment, either may happen after each.
 */
const mayBe = (
  condition: unknown,
  holds: boolean,
  id: string,
  from: readonly Outcome[]
): readonly Outcome[] => {
  if (condition === undefined) {
    return holds ? from : [];
  }
  const text =
    isRecord(condition) && typeof condition.$expr === "string"
      ? condition.$expr
      : "";
  const asked = askedFor(text, id);
  if (asked !== undefined) {
    return from.filter((outcome) => asked.includes(outcome) === holds);
  }
  return holds
    ? from.filter((outcome) =>
        partsOf(text).every(
          (part) => askedFor(part, id)?.includes(outcome) !== false
        )
      )
    : from;
};

/** An outcome ended by a Stop, with its error code where known. */
interface Raised {
  readonly outcome: Outcome;
  readonly code: string | undefined;
}

/** What comes of a list of steps: those that may run on a yes and without one alike, the calls among them and in what they hold, the outcomes it may (and surely may) be left with, and those a Stop ends it for, which a Try around it may catch. */
interface Walked {
  readonly loose: ReadonlySet<JsonRecord>;
  readonly calls: readonly JsonRecord[];
  readonly left: readonly Outcome[];
  readonly sure: readonly Outcome[];
  readonly stopped: readonly Raised[];
  readonly sureStopped: readonly Raised[];
}

/** The outcomes in any of `lists`, each once. */
const anyOf = (...lists: readonly (readonly Outcome[])[]): readonly Outcome[] =>
  everyOutcome.filter((outcome) =>
    lists.some((list) => list.includes(outcome))
  );

/** The stopped outcomes in any of `lists`, each `(outcome, code)` once. */
const allRaised = (
  ...lists: readonly (readonly Raised[])[]
): readonly Raised[] => {
  const seen = new Set<string>();
  const out: Raised[] = [];
  for (const list of lists) {
    for (const item of list) {
      const key = `${item.outcome}:${item.code ?? ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
  }
  return out;
};

/** Splits `stopped` into what a Try's `catch` matching `wanted` takes vs leaves for an outer Try. */
const partitionRaised = (
  stopped: readonly Raised[],
  wanted: string | undefined
): { matched: readonly Raised[]; unmatched: readonly Raised[] } => {
  if (wanted === undefined) {
    return { matched: stopped, unmatched: [] };
  }
  const matched: Raised[] = [];
  const unmatched: Raised[] = [];
  for (const item of stopped) {
    if (item.code === undefined || item.code === wanted) {
      matched.push(item);
    } else {
      unmatched.push(item);
    }
  }
  return { matched, unmatched };
};

/** What a Try's `catch` takes from its `try`'s Stops: only matching error codes, keeping `when`-guarded catches out of `sure` (so Publish stays silent where `when` can't be proved). */
const catchPlan = (
  step: JsonRecord,
  stopped: readonly Raised[],
  sureStopped: readonly Raised[]
) => {
  const catchObj = own(step, "catch");
  const wanted =
    isRecord(catchObj) && typeof catchObj.code === "string"
      ? catchObj.code
      : undefined;
  const hasWhen = isRecord(catchObj) && catchObj.when !== undefined;
  const caught = childOf(catchObj, "do");
  const may = partitionRaised(stopped, wanted);
  const sure = partitionRaised(sureStopped, wanted);
  return {
    steps: Array.isArray(caught) ? caught : [],
    matchedOutcomes: anyOf(may.matched.map(({ outcome }) => outcome)),
    sureMatchedOutcomes: hasWhen
      ? []
      : anyOf(sure.matched.map(({ outcome }) => outcome)),
    uncaught: allRaised(may.unmatched, ...(hasWhen ? [may.matched] : [])),
    sureUncaught: sure.unmatched,
  };
};

/**
 * Goes through `steps` as a run may from the outcomes `from` of step `id`,
 * by their own rules (`mayBe`), the ways of branches, Try/catch and what
 * stops the run. A branch on the answer is what its ways hold; any other step
 * is itself.
 */
const walk = (
  steps: readonly unknown[],
  id: string,
  from: readonly Outcome[],
  sureFrom: readonly Outcome[] = from
): Walked => {
  const loose = new Set<JsonRecord>();
  const calls: JsonRecord[] = [];
  let left = from;
  let sure = sureFrom;
  let stopped: readonly Raised[] = [];
  let sureStopped: readonly Raised[] = [];
  for (const each of steps.filter((step) => isRecord(step))) {
    const runs = mayBe(each.if, true, id, left);
    const sureRuns = mayBe(each.if, true, id, sure);
    const either = runs.includes("yes") && runs.length > 1;
    const sureEither = sureRuns.includes("yes") && sureRuns.length > 1;
    const skips = mayBe(each.if, false, id, left);
    const sureSkips = mayBe(each.if, false, id, sure);
    if (each.type === "raise" || each.type === "end") {
      // An early finish is the run's own return: no Try takes it back.
      if (each.type === "raise") {
        const code = raisedCode(each);
        stopped = allRaised(
          stopped,
          runs.map((outcome) => ({ outcome, code }))
        );
        sureStopped = allRaised(
          sureStopped,
          sureRuns.map((outcome) => ({ outcome, code }))
        );
      }
      left = skips;
      sure = sureSkips;
      continue;
    }
    if (each.type === "try") {
      const tried = own(each, "try");
      const inner = walk(Array.isArray(tried) ? tried : [], id, runs, sureRuns);
      const plan = catchPlan(each, inner.stopped, inner.sureStopped);
      const caught = walk(
        plan.steps,
        id,
        plan.matchedOutcomes,
        plan.sureMatchedOutcomes
      );
      calls.push(...inner.calls, ...caught.calls);
      const onIt = mentions(each, ({ name }) => name === id);
      if (onIt ? inner.loose.size > 0 || caught.loose.size > 0 : either) {
        loose.add(each);
      }
      left = anyOf(skips, inner.left, caught.left);
      sure = anyOf(sureSkips, inner.sure, caught.sure);
      stopped = allRaised(stopped, plan.uncaught, caught.stopped);
      sureStopped = allRaised(
        sureStopped,
        plan.sureUncaught,
        caught.sureStopped
      );
      continue;
    }
    if (each.type !== "if") {
      if (either) {
        loose.add(each);
      }
      if (sureEither && each.type === "call") {
        calls.push(each);
      }
      const held = own(each, "do");
      calls.push(
        ...walk(Array.isArray(held) ? held : [], id, runs, sureRuns).calls
      );
      continue;
    }
    const ways = (["then", "else"] as const).map((way) => {
      const list = own(each, way);
      return walk(
        Array.isArray(list) ? list : [],
        id,
        mayBe(each.condition, way === "then", id, runs),
        mayBe(each.condition, way === "then", id, sureRuns)
      );
    });
    calls.push(...ways.flatMap((way) => way.calls));
    const onIt = mentions(each.condition, ({ name }) => name === id);
    if (onIt ? ways.some((way) => way.loose.size > 0) : either) {
      loose.add(each);
    }
    left = anyOf(skips, ...ways.map((way) => way.left));
    sure = anyOf(sureSkips, ...ways.map((way) => way.sure));
    stopped = allRaised(stopped, ...ways.map((way) => way.stopped));
    sureStopped = allRaised(sureStopped, ...ways.map((way) => way.sureStopped));
  }
  return { loose, calls, left, sure, stopped, sureStopped };
};

/** What the result of step `id` may reach, including through a repeat's local cursor. */
const reachedBy = (steps: readonly JsonRecord[], id: string) => {
  const names = new Set([id]);
  // Steps come outermost first, so a nested repeat owns its own body.
  const enclosing = new Map<JsonRecord, JsonRecord>();
  for (const step of steps) {
    if (step.type === "repeat" && Array.isArray(step.do)) {
      for (const inner of stepsIn(step.do)) {
        enclosing.set(inner, step);
      }
    }
  }
  const cursors = new Set<JsonRecord>();
  const reads =
    (loop: JsonRecord | undefined) =>
    ({ name }: RootRead) =>
      name === "current"
        ? loop !== undefined && cursors.has(loop)
        : names.has(name);
  const readsAt = (step: JsonRecord) => reads(enclosing.get(step));
  let before = 0;
  while (names.size + cursors.size > before) {
    before = names.size + cursors.size;
    for (const each of steps) {
      const fields = ownFields(each);
      const reached = readsAt(each);
      // A post-body rule or collection can change the resulting list,
      // but cannot hold back a write on the first turn.
      if (each.type === "repeat") {
        // Only the starting value can affect a guard on the first turn.
        if (mentions(fields.initial, reached)) {
          cursors.add(each);
        }
        const local = reads(each);
        const advances = mentions(fields.next, local);
        const anyTurn = (read: RootRead) =>
          local(read) || (advances && read.name === "current");
        const changesLength = mentions(fields.until, anyTurn);
        if (
          changesLength &&
          stepsIn([each]).some((step) => step.state !== undefined)
        ) {
          names.add("state");
        }
        if (changesLength || mentions(fields.collect, anyTurn)) {
          names.add(String(each.id));
        }
      } else if (each.type === "forEach" && mentions(fields.collect, reached)) {
        names.add(String(each.id));
      }
      const { collect: _collect, ...rest } = fields;
      if (mentions(each.type === "repeat" ? each.if : rest, reached)) {
        for (const held of stepsIn([each])) {
          names.add(String(held.id));
          if (held.state !== undefined) {
            names.add("state");
          }
        }
      }
    }
  }
  return readsAt;
};

/** Whether every way past a step requires a yes. A list loop may have no items. */
const requiresApproval = (
  step: JsonRecord,
  ways: readonly boolean[],
  id: string
): boolean => {
  if (step.if !== undefined) {
    return false;
  }
  if (step.type === "repeat") {
    const exits = mayBe(step.until, true, id, everyOutcome);
    return ways[0] === true || (exits.length === 1 && exits[0] === "yes");
  }
  // A missing else or an empty catch lets a run through without waiting.
  return (
    (step.type === "if" || step.type === "try") &&
    ways.length === 2 &&
    ways.every(Boolean)
  );
};

/**
 * A repeat tests its rule after its body. Mark what follows it in the
 * same list and outside its holders, never its first turn or another way
 * of a branch. This also covers a decision inside the repeat.
 */
const pastRepeats = (document: JsonRecord, id: string): Set<JsonRecord> => {
  const held = new Set<JsonRecord>();
  const visit = (list: readonly unknown[]): boolean => {
    let waits = false;
    for (const step of list.filter((each) => isRecord(each))) {
      if (waits) {
        for (const later of stepsIn([step])) {
          held.add(later);
        }
      } else {
        // Visit every list even when its holder can be skipped. A repeat
        // may still hold back a later write in that same list.
        waits = requiresApproval(step, listsIn(step).map(visit), id);
      }
    }
    return waits;
  };
  if (Array.isArray(document.steps)) {
    visit(document.steps);
  }
  return held;
};

/** Whether `step` ends the run, or holds a step that does. */
const mayStop = (step: JsonRecord): boolean =>
  stepsIn([step]).some(({ type }) => type === "raise" || type === "end");

/** What decides whether `step`, or what it holds, runs. */
const guardsOf = (step: JsonRecord): unknown[] => [
  step.if,
  ...(step.type === "if" ? [step.condition] : []),
  ...(step.type === "forEach" ? [step.items, step.while] : []),
];

/** Whether call `step` only reads: the run's files or the Brain, whose actions are known by name. */
const onlyReads = (step: JsonRecord): boolean =>
  step.brain !== undefined ||
  (step.files !== undefined &&
    (step.action === "read" || step.action === "list"));

/**
 * Of `calls`, which may run on a yes to step `id` and without one alike, those
 * its answer surely doesn't hold back, so Publish may say so. `later` is all
 * that follows the step, `apart` what of it a run also comes to without
 * asking. Left out is a call that:
 * - only reads, or is given the answer itself: it records what was said;
 * - runs by something else that may come from the answer, such as a choice
 *   made in a comment, or comes after a stop that does;
 * - runs by a rule of its own where the question may not have been asked:
 *   the two may be each other's opposite.
 */
const unheldOf = (
  document: JsonRecord,
  id: string,
  calls: readonly JsonRecord[],
  later: readonly JsonRecord[],
  apart: readonly JsonRecord[]
): string[] => {
  const steps = stepsIn(later);
  const readsAt = reachedBy(allSteps(document), id);
  const past = pastRepeats(document, id);
  /** Whether it reads the answer in a way `mayBe` can't tell a yes by. */
  const unclear =
    (step: JsonRecord) =>
    (guard: unknown): boolean => {
      const text = isRecord(guard) ? guard.$expr : undefined;
      return (
        typeof text === "string" &&
        askedFor(text, id) === undefined &&
        partsOf(text).some(
          (part) =>
            askedFor(part, id) === undefined &&
            rootReads(part).some(readsAt(step))
        )
      );
    };
  const isUnclear = (step: JsonRecord): boolean =>
    guardsOf(step).some(unclear(step));
  // `walk` takes no stop out of a loop.
  const stop = steps.findIndex(
    (step) =>
      (isUnclear(step) && mayStop(step)) ||
      (loopRoot(step.type) !== undefined &&
        stepsIn([step]).some(
          (each) => mayStop(each) && mentions(guardsOf(each), readsAt(each))
        ))
  );
  const holders = [
    ...steps.filter(isUnclear),
    ...stepsIn(apart).filter(
      (step) => step.type === "if" || step.if !== undefined
    ),
  ];
  const left = new Set(holders.flatMap((step) => stepsIn([step])));
  return calls
    .filter(
      (call) =>
        !left.has(call) &&
        !past.has(call) &&
        (stop === -1 || steps.indexOf(call) < stop) &&
        !onlyReads(call) &&
        !mentions(
          call.args,
          ({ name, member }) => name === id && member !== "payload"
        )
    )
    .map((call) => String(call.id));
};

/** What follows the steps that hold the one at `pointer`. */
interface Past {
  readonly steps: readonly JsonRecord[];
  /** What of them a run also comes to where a rule around the step passed it by. */
  readonly apart: readonly JsonRecord[];
  readonly calls: readonly JsonRecord[];
  /** Whether any run on a yes and without one alike. */
  readonly goesOn: boolean;
}

/** Goes on from what comes of the rest of the step's own list (`here`), from the innermost holder out. */
const pastOf = (document: JsonRecord, pointer: string, here: Walked): Past => {
  const { id } = stepAt(document, pointer).step;
  const steps: JsonRecord[] = [];
  const apart: JsonRecord[] = [];
  const calls: JsonRecord[] = [];
  let { left, sure, stopped, sureStopped } = here;
  let goesOn = false;
  let skipped = false;
  for (const { index: end, groups } of [
    ...pointer.matchAll(/\/(?<place>\d+)(?=\/)/gu),
  ].toReversed()) {
    const place = `/${groups?.place ?? ""}`;
    const holder = stepAt(document, `${pointer.slice(0, end)}${place}`);
    // A Try goes on after a Stop among the steps it tries, unless its catch skips that code or ends the run.
    if (pointer.startsWith("/try/", end + place.length)) {
      const plan = catchPlan(holder.step, stopped, sureStopped);
      const then = walk(
        plan.steps,
        String(id),
        plan.matchedOutcomes,
        plan.sureMatchedOutcomes
      );
      calls.push(...then.calls);
      left = anyOf(left, then.left);
      sure = anyOf(sure, then.sure);
      stopped = allRaised(plan.uncaught, then.stopped);
      sureStopped = allRaised(plan.sureUncaught, then.sureStopped);
    }
    const outer = holder.list
      .slice(holder.index + 1)
      .filter((each) => isRecord(each));
    const found = walk(outer, String(id), left, sure);
    ({ left, sure } = found);
    stopped = allRaised(stopped, found.stopped);
    sureStopped = allRaised(sureStopped, found.sureStopped);
    goesOn ||= found.loose.size > 0;
    steps.push(...outer);
    calls.push(...found.calls);
    skipped ||= holder.step.type === "if" || holder.step.if !== undefined;
    if (skipped) {
      apart.push(...outer);
    }
  }
  return { steps, apart, calls, goesOn };
};

export const followingIn = (document: JsonRecord, id: string): Following => {
  const pointer = pointerOf(sourceOf(document), id);
  const { list, index, step } = stepAt(document, pointer);
  const after = list.slice(index + 1).filter((each) => isRecord(each));
  const inside = stepsIn(after);
  const ids = new Set(
    inside.flatMap((each) => (typeof each.id === "string" ? [each.id] : []))
  );
  const reads = ({ name }: RootRead): boolean => name === id;
  const branches = (each: JsonRecord): boolean =>
    each.type === "if" && mentions(each.condition, reads);
  /** Whether it asks anything of the result: whether anyone answered, too. */
  const asks = (each: JsonRecord): boolean =>
    mentions(each.if, reads) || branches(each);
  // A branch's own two ways stand for a yes and a no.
  const start: readonly Outcome[] =
    step.type === "if"
      ? (["then", "else"] as const).flatMap((way) => {
          const held = own(step, way);
          const from = way === "then" ? "yes" : "no";
          return walk(Array.isArray(held) ? held : [], id, [from]).left;
        })
      : everyOutcome;
  const here = walk(after, id, start);
  const past = pastOf(document, pointer, here);
  // What a run also comes to where the step was skipped.
  const apart = step.if === undefined ? past.apart : [...after, ...past.steps];
  const [first] = after;
  const into =
    step.type === "decide" &&
    first?.type === "if" &&
    first.if === undefined &&
    isRecord(first.condition) &&
    first.condition.$expr === approvedText(step)
      ? String(first.id)
      : undefined;
  const moves = into === undefined ? after : after.slice(1);
  const readers = readersWhere(
    document,
    ({ name }) => ids.has(name),
    new Set(inside)
  );
  return {
    steps: after.map((each) => ({
      id: String(each.id),
      title: typeof each.title === "string" ? each.title : undefined,
      ruled: !here.loose.has(each),
    })),
    branched: [...after, ...past.steps].some(
      (each) =>
        each.type === "if" &&
        mentions(
          each.condition,
          (read) => reads(read) && read.member === "approved"
        )
    ),
    goesOn: past.goesOn,
    into,
    movable:
      moves.length > 0 &&
      moves.every((each) => here.loose.has(each) && !asks(each)) &&
      readers.length === 0,
    readers,
    unheld:
      step.type === "decide"
        ? unheldOf(
            document,
            id,
            [...here.calls, ...past.calls],
            [...after, ...past.steps],
            apart
          )
        : [],
    seen: {
      steps: after.map((each) => String(each.id)),
      target: JSON.stringify([
        step.type,
        step.if,
        ...(step.type === "if" ? [step.condition, step.then] : [into ?? null]),
      ]),
    },
  };
};

/** What follows step `id` in `source` (`Following`). */
export const followingSteps = (source: string, id: string): Following =>
  followingIn(documentOf(source), id);
