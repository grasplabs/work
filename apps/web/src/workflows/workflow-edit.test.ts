/* oxlint-disable unicorn/no-thenable -- an if step's list is its then */
import { isRecord } from "@grasp-os/shared/json";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { i18n, setupI18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { messages as dutch } from "../locales/nl/messages.po";
import {
  addPath,
  deleteFirstPath,
  firstPathOf,
  movePath,
} from "./choice-paths.ts";
import {
  StepEditError,
  documentOf,
  isStepId,
  newStepId,
  stepIdsOf,
  stepRecordAt,
  topSteps,
  pointerOf,
} from "./draft-document.ts";
import { exampleSource } from "./example-workflow.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import {
  callableMembers,
  insertAction,
  lackFor,
  stepFor,
} from "./insert-action.ts";
import { neverRuns, strandedBy } from "./never-runs.ts";
import { askSoul, withAttachedFiles } from "./step-bindings.ts";
import {
  fieldReaders,
  referencingSteps,
  requireSameTarget,
  workflowResult,
} from "./step-readers.ts";
import {
  anchorOf,
  deleteStep,
  duplicateStep,
  insertAtOf,
  insertStep,
  moveStep,
  keptInOrder,
  updateStep,
  stepIdsWithin,
  updateTop,
} from "./workflow-edit.ts";

const workflow = {
  $schema: "https://joingrasp.app/schemas/workflow.v1.json",
  args: { kind: "object", fields: {} },
  returns: { kind: "string" },
  result: { $expr: "summary.text" },
  bindings: {
    model: { contract: "model@1" },
    connectors: {
      crm: { contract: "crm.records@1", title: "Records" },
      mail: { contract: "mail.send@1" },
    },
    decisions: { approve: { contract: "decision@1" } },
    apps: {
      notes: {
        app: "app_1",
        functions: { fn_1: "notes.create" },
        title: "Notes",
      },
    },
  },
  steps: [
    {
      id: "lookup",
      type: "call",
      connection: "crm",
      action: "contacts.find",
      args: { email: { $expr: "args.email" } },
    },
    {
      id: "check",
      type: "if",
      condition: { $expr: "lookup.found" },
      then: [
        {
          id: "summary",
          type: "generate",
          instructions: "Summarise",
          input: { $expr: "lookup" },
          returns: { kind: "string" },
        },
      ],
    },
    {
      id: "guarded",
      type: "try",
      try: [{ id: "notify", type: "wait", for: "1 hour" }],
      catch: { code: "x" },
    },
  ],
};

const source = JSON.stringify(workflow, null, 2);

/** What `keys` lead to in `text`'s workflow, if anything. */
const at = (text: string, ...keys: (string | number)[]): unknown => {
  let value: unknown = documentOf(text);
  for (const key of keys) {
    value =
      typeof value === "object" && value !== null
        ? Object.entries(value).find(([name]) => name === String(key))?.[1]
        : undefined;
  }
  return value;
};

/** The IDs of the steps in the list `keys` lead to in `text`'s workflow. */
const idsAt = (text: string, ...keys: (string | number)[]): unknown[] => {
  const list = at(text, ...keys);
  return Array.isArray(list)
    ? list.map((_step: unknown, index) => at(text, ...keys, index, "id"))
    : [];
};

/** The keys of `value`, an object, in their order. */
const keysOf = (value: unknown): string[] =>
  typeof value === "object" && value !== null ? Object.keys(value) : [];

/** A branch step whose condition is `expression`. */
const branch = (id: string, expression: string) => ({
  id,
  type: "if",
  condition: { $expr: expression },
  then: [],
});

// Who reads a step comes from the format's parser, loaded once.
await loadExpressionParser();

/** A Stop, with a rule of its own where one is given. */
const stopAs = (id: string, rule?: string) => ({
  id,
  type: "raise",
  ...(rule === undefined ? {} : { if: { $expr: rule } }),
  error: { code: `run.${id}`, message: "Stopped." },
});
/** A wait, with whatever `more` holds. */
const waitAs = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: "wait",
  for: "1 day",
  ...more,
});
/** A workflow of these steps, of which `stop` stops the run. */
const listOf = (...ids: string[]) =>
  JSON.stringify({
    steps: ids.map((id) =>
      id === "stop"
        ? { id, type: "raise", error: { code: "run.stop", message: "x" } }
        : { id, type: "wait", for: "1 day" }
    ),
  });

/** A workflow of a branch, `route`, with these steps on its ways and after it. */
const routeOf = (yes: unknown[], no: unknown[], after: unknown[]) =>
  JSON.stringify({
    steps: [
      {
        id: "route",
        type: "if",
        condition: { $expr: "args.late" },
        then: yes,
        else: no,
      },
      ...after,
    ],
  });

describe("step IDs", () => {
  it("allows what the format allows", () => {
    expect(["summary", "summary2"].map(isStepId)).toStrictEqual([true, true]);
    expect(
      ["Summary", "summary_2", "if", "state", "item"].map(isStepId)
    ).toStrictEqual([false, false, false, false, false]);
  });

  it("makes a fresh identifier from any base", () => {
    const taken = new Set(["summary", "summary2"]);
    expect(
      [
        "summary",
        "Send mail",
        "contacts.find",
        "2 things",
        "if",
        "___",
        "summary7",
      ].map((base) => newStepId(base, taken))
    ).toStrictEqual([
      "summary3",
      "sendMail",
      "contactsFind",
      "things",
      "if2",
      "step",
      "summary3",
    ]);
  });

  it("lists every step's ID, nested ones included", () => {
    expect([...stepIdsOf(documentOf(source))]).toStrictEqual([
      "lookup",
      "check",
      "summary",
      "guarded",
      "notify",
    ]);
  });
});

describe("adding a step", () => {
  it("inserts into the workflow's own steps at an index", () => {
    const made = insertStep(
      source,
      { ...topSteps, index: 1 },
      stepFor(source, { kind: "wait" }, i18n)
    );
    expect(made.id).toBe("wait");
    expect(made.pointer).toBe("/steps/1");
    expect(idsAt(made.source, "steps")).toStrictEqual([
      "lookup",
      "wait",
      "check",
      "guarded",
    ]);
    expect(at(made.source, "steps", 1)).toStrictEqual({
      id: "wait",
      type: "wait",
      for: "1 hour",
    });
  });

  it("appends past the end, and at the start of an empty workflow", () => {
    const empty = JSON.stringify({ $schema: "x", steps: [] });
    const first = insertStep(
      empty,
      { ...topSteps, index: 0 },
      stepFor(empty, { kind: "generate" }, i18n)
    );
    expect(first.pointer).toBe("/steps/0");
    const last = insertStep(
      first.source,
      { ...topSteps, index: 99 },
      stepFor(first.source, { kind: "generate" }, i18n)
    );
    expect(last.pointer).toBe("/steps/1");
    expect(last.id).toBe("askAi2");
  });

  it("creates a missing else and a catch's missing steps", () => {
    const intoElse = insertStep(
      source,
      { step: "/steps/1", path: "else", index: 0 },
      stepFor(source, { kind: "raise" }, i18n)
    );
    expect(intoElse.pointer).toBe("/steps/1/else/0");
    expect(at(intoElse.source, "steps", 1)).toMatchObject({
      else: [{ id: "stop", type: "raise" }],
    });
    const intoCatch = insertStep(
      source,
      { step: "/steps/2", path: "catch/do", index: 0 },
      stepFor(source, { kind: "wait" }, i18n)
    );
    expect(intoCatch.pointer).toBe("/steps/2/catch/do/0");
    expect(at(intoCatch.source, "steps", 2)).toMatchObject({
      catch: { code: "x", do: [{ id: "wait" }] },
    });
  });

  it("keeps every top-level key, in order", () => {
    const made = insertStep(
      source,
      { ...topSteps, index: 0 },
      stepFor(source, { kind: "wait" }, i18n)
    );
    expect(Object.keys(documentOf(made.source))).toStrictEqual(
      Object.keys(workflow)
    );
    expect(at(made.source, "bindings")).toStrictEqual(workflow.bindings);
  });

  it("refuses a list the step can't hold, and a step that isn't there", () => {
    expect(() =>
      insertStep(
        source,
        { step: "/steps/0", path: "then", index: 0 },
        stepFor(source, { kind: "wait" }, i18n)
      )
    ).toThrow(StepEditError);
    expect(() =>
      insertStep(
        source,
        { step: "/steps/9", path: "then", index: 0 },
        stepFor(source, { kind: "wait" }, i18n)
      )
    ).toThrow(StepEditError);
    expect(() =>
      insertStep(
        source,
        { step: "/steps/1", path: "__proto__", index: 0 },
        stepFor(source, { kind: "wait" }, i18n)
      )
    ).toThrow(StepEditError);
    expect(() =>
      insertStep(
        "not json",
        { ...topSteps, index: 0 },
        { type: "wait", for: "1 hour" }
      )
    ).toThrow(StepEditError);
  });

  it("keeps a given ID only when it is free and allowed", () => {
    const kept = insertStep(
      source,
      { ...topSteps, index: 0 },
      { type: "wait", for: "1 day", id: "pause" }
    );
    expect(kept.id).toBe("pause");
    const taken = insertStep(
      source,
      { ...topSteps, index: 0 },
      { type: "wait", for: "1 day", id: "lookup" }
    );
    expect(taken.id).toBe("wait");
  });

  it("lands beside the same step when made again on a draft that moved", () => {
    const between = anchorOf(source, { ...topSteps, index: 1 });
    const last = anchorOf(source, { step: "/steps/1", path: "then", index: 1 });
    expect(between).toStrictEqual({
      held: null,
      path: "steps",
      before: "check",
      after: "lookup",
    });
    // Someone else put a step first meanwhile.
    const moved = insertStep(
      source,
      { ...topSteps, index: 0 },
      { type: "wait", for: "1 day", id: "pause" }
    ).source;
    expect(between && insertAtOf(moved, between)).toStrictEqual({
      ...topSteps,
      index: 2,
    });
    expect(last && insertAtOf(moved, last)).toStrictEqual({
      step: "/steps/2",
      path: "then",
      index: 1,
    });
  });

  it("lands after the other neighbour once the one it went before is gone, and is refused once both are", () => {
    const between = anchorOf(source, { ...topSteps, index: 1 });
    const last = anchorOf(source, { step: "/steps/1", path: "then", index: 1 });
    const moved = insertStep(
      source,
      { ...topSteps, index: 0 },
      { type: "wait", for: "1 day", id: "pause" }
    ).source;
    // The step it went before is gone: after the other.
    const without = deleteStep(moved, "/steps/2");
    expect(between && insertAtOf(without, between)).toStrictEqual({
      ...topSteps,
      index: 2,
    });
    // Both are gone, or the list's step is.
    const bare = deleteStep(without, "/steps/1");
    expect(() => between && insertAtOf(bare, between)).toThrow(StepEditError);
    expect(() => last && insertAtOf(without, last)).toThrow(StepEditError);
  });
});

/** What core's own check says of `text`: nothing where it passes. */
const problems = (text: string) => {
  const checked = checkWorkflow(documentOf(text));
  return checked.ok ? [] : checked.problems;
};

/** A step that sends mail replied to at `expression`. */
const sends = (expression: string) => ({
  id: "send",
  type: "call",
  connection: "mail",
  args: { replyTo: { $expr: expression } },
});

/** A step that finishes the run. */
const ends = (id: string) => ({ id, type: "end" });

describe("deleteStep and referencingSteps", () => {
  it("deletes a step with the steps it holds", () => {
    const next = deleteStep(source, "/steps/1");
    expect(idsAt(next, "steps")).toStrictEqual(["lookup", "guarded"]);
    expect(stepIdsOf(documentOf(deleteStep(source, "/steps/1")))).not.toContain(
      "summary"
    );
  });

  it("deletes a later rule of a choice with its own path alone, the paths after it kept", () => {
    const path = (id: string, no: unknown[]) => ({
      id,
      type: "if",
      case: id,
      condition: { $expr: "true" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [ends(`${id}Done`)],
      else: no,
    });
    const choice = JSON.stringify({
      steps: [path("one", [path("two", [path("three", [ends("rest")])])])],
    });

    expect({
      gone: stepIdsWithin(choice, "two"),
      left: documentOf(deleteStep(choice, pointerOf(choice, "two"))),
      last: documentOf(deleteStep(choice, pointerOf(choice, "three"))),
      all: documentOf(deleteStep(choice, pointerOf(choice, "one"))),
    }).toStrictEqual({
      gone: ["two", "twoDone"],
      left: { steps: [path("one", [path("three", [ends("rest")])])] },
      last: { steps: [path("one", [path("two", [ends("rest")])])] },
      all: { steps: [] },
    });
  });

  it("leaves nothing to approve of a step added and deleted again, alone or with the block that holds it", () => {
    const empty = JSON.stringify({ steps: [branch("check", "true")] }, null, 2);
    const inside = { step: "/steps/0", path: "then", index: 0 };
    const kinds = ["generate", "decide", "waitForEvent"] as const;
    const added = kinds.map((kind) =>
      insertAction(empty, inside, { kind }, i18n)
    );
    let all = empty;
    for (const kind of kinds) {
      all = insertAction(all, inside, { kind }, i18n).source;
    }

    expect({
      declared: keysOf(at(all, "bindings")),
      each: added.map((made) => deleteStep(made.source, made.pointer)),
      block: documentOf(deleteStep(all, "/steps/0")),
    }).toStrictEqual({
      declared: ["model", "decisions", "events"],
      each: [empty, empty, empty],
      block: { steps: [] },
    });
  });

  it("leaves the example only its model once its whole approval branch is deleted", () => {
    const example = exampleSource(i18n);
    const next = deleteStep(example, pointerOf(example, "priority"));

    expect({
      problems: [problems(example), problems(next)],
      steps: idsAt(next, "steps"),
      bindings: at(next, "bindings"),
    }).toStrictEqual({
      problems: [[], []],
      steps: ["triage"],
      bindings: { model: { contract: "grasp/model-step" } },
    });
  });

  it("keeps a declaration another step or an expression uses, one that says more, one of another name and one nothing used before", () => {
    const ask = { id: "ask", type: "generate" };
    const approve = { id: "approve", type: "decide", decision: "approval" };
    const reply = { id: "reply", type: "waitForEvent", events: "replies" };
    const bare = {
      model: { contract: "grasp/model-step" },
      decisions: { approval: { contract: "grasp/approval" } },
      events: { replies: { contract: "grasp/email-reply" } },
    };
    /** The declarations left as the first of `steps` goes. */
    const left = (
      steps: readonly unknown[],
      bindings: unknown = bare,
      more: Record<string, unknown> = {}
    ) =>
      at(
        deleteStep(JSON.stringify({ ...more, bindings, steps }), "/steps/0"),
        "bindings"
      );
    const { model, decisions, events } = bare;
    const titled = {
      model: { ...model, title: "Ours" },
      decisions: { approval: { ...decisions.approval, title: "Finance" } },
      events: { answers: events.replies },
    };

    expect({
      used: [ask, approve, reply].map((step) =>
        left([
          step,
          { id: "loop", type: "forEach", do: [{ ...step, id: "b" }] },
        ])
      ),
      read: [
        left([reply, sends("inbox.replies")]),
        left([reply, sends('inbox["replies"]')]),
        left([reply], bare, { result: { $expr: "inbox?.replies" } }),
      ],
      titled: [
        left([ask], titled),
        left([approve], titled),
        left([{ ...reply, events: "answers" }], titled),
      ],
      unusedBefore: left([{ id: "pause", type: "wait" }]),
      // What goes is its own alone, and with the last that read the address.
      own: [
        left([ask]),
        left([approve]),
        left([reply, sends("inbox.replies2")]),
        left([sends("inbox.replies")]),
      ],
      numbered: left([{ ...approve, decision: "approval2" }], {
        decisions: { ...titled.decisions, approval2: decisions.approval },
      }),
    }).toStrictEqual({
      used: [bare, bare, bare],
      read: [bare, bare, bare],
      titled: [titled, titled, titled],
      unusedBefore: bare,
      own: [
        { decisions, events },
        { model, events },
        { model, decisions },
        { model, decisions },
      ],
      numbered: { decisions: titled.decisions },
    });
  });

  it("refuses a pointer that names no step", () => {
    expect(() => deleteStep(source, "/steps/7")).toThrow(StepEditError);
    expect(() => deleteStep(source, "/bindings")).toThrow(StepEditError);
    expect(() => deleteStep(source, "/steps/0/args")).toThrow(StepEditError);
  });

  it("finds what reads a step by an expression", () => {
    expect(referencingSteps(source, "lookup")).toStrictEqual([
      "check",
      "summary",
    ]);
    expect(referencingSteps(source, "summary")).toStrictEqual([workflowResult]);
    // Deleting the branch takes its summary, which the result reads.
    expect(referencingSteps(source, "check")).toStrictEqual([workflowResult]);
    expect(referencingSteps(source, "notify")).toStrictEqual([]);
    expect(referencingSteps(source, "missing")).toStrictEqual([]);
  });

  it("matches root reads only, as JavaScript reads them", () => {
    const text = JSON.stringify({
      $schema: "x",
      steps: [
        { id: "a", type: "wait", for: "1 hour" },
        branch("b", "args.a && ab.c && x.a"),
        branch("c", "(a).ok"),
        branch("d", "({ ...a, x: 1 }).x"),
        branch("e", "[...a].length > 0"),
        branch("f", "/a/u.test(args.s) // a"),
        branch("g", "args.s /* a */ === 'a'"),
        branch("h", "args.list.some((a) => a.ok)"),
        branch("i", "args.list.some(({ a }) => a)"),
      ],
    });
    expect(referencingSteps(text, "a")).toStrictEqual(["c", "d", "e"]);
  });
});

describe(fieldReaders, () => {
  it("finds what reads a step's field by its name, never the step whole or another field", () => {
    const text = JSON.stringify({
      $schema: "x",
      result: { $expr: "ask?.brief" },
      steps: [
        { id: "ask", type: "generate", instructions: "Ask" },
        branch("dot", "ask.urgent"),
        branch("bracket", 'ask["urgent"] && args.x'),
        branch("whole", "Object.keys(ask).length > 0"),
        branch("other", "ask.brief.length > 0"),
        branch("param", "args.list.some((ask) => ask.urgent)"),
      ],
    });
    expect({
      urgent: fieldReaders(text, "ask", "urgent"),
      brief: fieldReaders(text, "ask", "brief"),
      gone: fieldReaders(text, "ask", "gone"),
    }).toStrictEqual({
      urgent: ["dot", "bracket"],
      brief: ["other", workflowResult],
      gone: [],
    });
  });
});

describe("changing a step", () => {
  it("sets and removes fields, and never changes the ID", () => {
    const next = updateStep(source, "/steps/1/then/0", {
      title: "Write the summary",
      id: "renamed",
      input: undefined,
      instructions: "Summarise briefly",
    });
    const step = at(next, "steps", 1, "then", 0);
    expect(step).toStrictEqual({
      id: "summary",
      type: "generate",
      instructions: "Summarise briefly",
      returns: { kind: "string" },
      title: "Write the summary",
    });
    expect(keysOf(step)[0]).toBe("id");
  });
});

describe("the workflow's result", () => {
  it("sets the workflow's result, every other key kept in its order", () => {
    const next = documentOf(updateTop(source, { result: { $expr: "lookup" } }));
    expect(next.result).toStrictEqual({ $expr: "lookup" });
    expect(Object.keys(next)).toStrictEqual(Object.keys(workflow));
  });

  it("removes the result and what it says it gives back together", () => {
    expect(
      keysOf(
        documentOf(updateTop(source, { result: undefined, returns: undefined }))
      )
    ).toStrictEqual(["$schema", "args", "bindings", "steps"]);
  });
});

describe("duplicating a step", () => {
  it("copies a step with fresh IDs right after it", () => {
    const made = duplicateStep(source, "/steps/1");
    expect(made.id).toBe("check2");
    expect(made.pointer).toBe("/steps/2");
    expect(idsAt(made.source, "steps")).toStrictEqual([
      "lookup",
      "check",
      "check2",
      "guarded",
    ]);
    expect(at(made.source, "steps", 2, "then", 0, "id")).toBe("summary2");
    expect([...stepIdsOf(documentOf(made.source))]).toHaveLength(7);
  });

  it("points the copy's own expressions at its own steps", () => {
    const text = JSON.stringify({
      $schema: "x",
      steps: [
        {
          id: "loop",
          type: "forEach",
          items: { $expr: "args.items" },
          do: [
            { id: "ask", type: "wait", for: "1 hour" },
            {
              id: "use",
              type: "if",
              condition: { $expr: "ask.ok && args.ask" },
              then: [],
            },
          ],
        },
      ],
    });
    const made = duplicateStep(text, "/steps/0").source;
    expect(idsAt(made, "steps", 1, "do")).toStrictEqual(["ask2", "use2"]);
    expect(at(made, "steps", 1, "do", 1, "condition", "$expr")).toBe(
      "ask2.ok && args.ask"
    );
  });

  it("renames only the copy's reads: never words in strings, comments, regular expressions, keys, properties or parameters", () => {
    const text = JSON.stringify({
      $schema: "x",
      steps: [
        {
          id: "loop",
          type: "forEach",
          items: { $expr: "args.items" },
          do: [
            { id: "ask", type: "wait", for: "1 hour" },
            {
              id: "use",
              type: "if",
              condition: {
                $expr: `({ ask: ask.id, ask }).ask && ask.status === 'ask' && \`ask \${ask.id}\` !== args.ask`,
              },
              then: [],
            },
            {
              id: "spread",
              type: "if",
              condition: {
                $expr: `({ ...ask, x: 1 }).x && [...ask.list].length > 0 && /ask/u.test(args.ask) /* ask */ && args.list.some((ask) => ask)`,
              },
              then: [],
            },
          ],
        },
      ],
    });
    const made = duplicateStep(text, "/steps/0").source;
    expect(at(made, "steps", 1, "do", 1, "condition", "$expr")).toBe(
      `({ ask: ask2.id, ask: ask2 }).ask && ask2.status === 'ask' && \`ask \${ask2.id}\` !== args.ask`
    );
    expect(at(made, "steps", 1, "do", 2, "condition", "$expr")).toBe(
      `({ ...ask2, x: 1 }).x && [...ask2.list].length > 0 && /ask/u.test(args.ask) /* ask */ && args.list.some((ask) => ask)`
    );
  });
});

describe("finding a step by its ID", () => {
  it("lets a retry change only untouched fields and refuses a deletion with new readers", () => {
    const changed = updateStep(source, "/steps/0", {
      title: "Someone else's title",
    });
    expect(() => {
      requireSameTarget(source, changed, { id: "lookup", fields: ["args"] });
    }).not.toThrow();
    expect(() => {
      requireSameTarget(source, changed, { id: "lookup", fields: ["title"] });
    }).toThrow(StepEditError);
    const result = updateTop(source, { result: { $expr: "notify" } });
    expect(() => {
      requireSameTarget(source, result, {
        id: null,
        fields: ["result", "returns"],
      });
    }).toThrow(StepEditError);
    expect(() => {
      requireSameTarget(source, result, { id: "guarded" });
    }).toThrow(StepEditError);
  });

  it("finds it wherever it now stands, and refuses one that is gone", () => {
    expect([
      pointerOf(source, "lookup"),
      pointerOf(source, "summary"),
      pointerOf(source, "notify"),
    ]).toStrictEqual(["/steps/0", "/steps/1/then/0", "/steps/2/try/0"]);
    expect(() => pointerOf(source, "gone")).toThrow(StepEditError);
    expect(stepIdsWithin(source, "check")).toStrictEqual(["check", "summary"]);
  });
});

/** A step that answers, and reads the answer of `read`, if given. */
const reads = (id: string, read?: string) => ({
  id,
  type: "generate",
  instructions: "Read it",
  input: read === undefined ? {} : { it: { $expr: `${read}.answer` } },
  returns: { kind: "object", fields: { answer: { kind: "string" } } },
});

/** The kinds of `choices` whose step, put first in `draft`, the format's own check refuses, and why. */
const refusedIn = (
  draft: string,
  choices: readonly Parameters<typeof insertAction>[2][]
) =>
  choices.flatMap((choice) => {
    const made = insertAction(draft, { ...topSteps, index: 0 }, choice, i18n);
    const checked = checkWorkflow(documentOf(made.source));
    return checked.ok ? [] : [[choice.kind, checked.problems]];
  });

describe("the picker's steps", () => {
  it("makes every kind a draft can save and fill in", () => {
    expect(stepFor(source, { kind: "if" }, i18n)).toStrictEqual({
      type: "if",
      condition: { $expr: "true" },
      then: [],
      else: [],
    });
    expect(stepFor(source, { kind: "try" }, i18n)).toStrictEqual({
      type: "try",
      try: [],
      catch: { do: [] },
    });
    expect(stepFor(source, { kind: "decide" }, i18n)).toMatchObject({
      decision: "approve",
      recipients: ["role:admin"],
    });
    expect(stepFor(source, { kind: "raise" }, i18n)).toMatchObject({
      error: { code: "run.stopped", message: "The run stopped here." },
    });
    expect(
      stepFor(source, { kind: "connection", alias: "crm", action: "x.y" }, i18n)
    ).toStrictEqual({
      type: "call",
      connection: "crm",
      action: "x.y",
      args: {},
    });
  });

  it("writes a new step's words in the builder's language, and leaves those already in the draft as they are", () => {
    const start = { ...topSteps, index: 0 };
    const english = insertAction(source, start, { kind: "raise" }, i18n);
    const builder = setupI18n({ locale: "nl", messages: { nl: dutch } });
    const stopped = insertAction(
      english.source,
      start,
      { kind: "raise" },
      builder
    );
    const asked = insertAction(
      stopped.source,
      start,
      { kind: "decide" },
      builder
    );

    expect(at(asked.source, "steps")).toMatchObject([
      { id: "approval", decision: "approve", prompt: "Mag dit doorgaan?" },
      {
        id: "stop2",
        error: { code: "run.stopped2", message: "De run is hier gestopt." },
      },
      {
        id: "stop",
        error: { code: "run.stopped", message: "The run stopped here." },
      },
      ...workflow.steps,
    ]);
  });

  it("lists what the workflow may call", () => {
    expect(
      callableMembers(source).map((member) => [member.holder, member.member])
    ).toStrictEqual([
      ["Records", "contacts.find"],
      ["Notes", "notes.create"],
    ]);
    expect(callableMembers("nope")).toStrictEqual([]);
  });

  it("says what the workflow lacks for a step to pass", () => {
    const bare = JSON.stringify({ $schema: "x", steps: [] });
    const waits = JSON.stringify({
      $schema: "x",
      bindings: { events: { hook: { contract: "event@1" } } },
      steps: [
        {
          id: "hear",
          type: "waitForEvent",
          events: "hook",
          eventType: "invoice.paid",
          timeout: "1 day",
        },
      ],
    });
    expect(
      (["generate", "decide", "waitForEvent", "wait"] as const).map((kind) => [
        lackFor(bare, { kind }),
        lackFor(source, { kind }),
        lackFor(waits, { kind }),
      ])
    ).toStrictEqual([
      ["model", null, "model"],
      ["decisions", null, "decisions"],
      ["events", "events", null],
      [null, null, null],
    ]);
    expect(stepFor(waits, { kind: "waitForEvent" }, i18n)).toMatchObject({
      events: "hook",
      eventType: "invoice.paid",
    });
  });

  it("waits for a reply to the run's own mail where the draft knows no event, beside the sources it declares, never for a made-up one", () => {
    const declared = JSON.stringify({
      $schema: "x",
      bindings: { events: { hook: { contract: "event@1" } } },
      steps: [],
    });
    const made = documentOf(
      insertAction(
        declared,
        { ...topSteps, index: 0 },
        { kind: "waitForEvent" },
        i18n
      ).source
    );

    expect(made).toMatchObject({
      bindings: {
        events: {
          hook: { contract: "event@1" },
          replies: { contract: "grasp/email-reply" },
        },
      },
      steps: [{ events: "replies", eventType: "grasp.email.reply" }],
    });
  });

  it("reads the step at a pointer, its ID included", () => {
    expect(stepRecordAt(source, "/steps/1/then/0")).toMatchObject({
      id: "summary",
      type: "generate",
    });
    expect(stepRecordAt(source, "/steps/1/then")).toBeUndefined();
    expect(stepRecordAt(source, "/bindings")).toBeUndefined();
    expect(stepRecordAt("nope", "/steps/0")).toBeUndefined();
  });

  it("makes, of every kind, a step the format's own check passes, and in an empty draft each kind that declares what it needs itself", () => {
    const text = JSON.stringify({
      $schema: "https://joingrasp.app/schemas/workflow.v1.json",
      bindings: {
        model: { contract: "model@1" },
        decisions: { approve: { contract: "decision@1" } },
        events: { hook: { contract: "event@1" } },
        connectors: { crm: { contract: "crm@1" } },
      },
      steps: [],
    });
    const kinds = [
      { kind: "generate" },
      { kind: "if" },
      { kind: "forEach" },
      { kind: "try" },
      { kind: "decide" },
      { kind: "wait" },
      { kind: "waitForEvent" },
      { kind: "raise" },
      { kind: "connection", alias: "crm", action: "contacts.find" },
    ] as const;
    // The kinds that declare what they need themselves.
    const alone = [
      { kind: "generate" },
      { kind: "decide" },
      { kind: "recall" },
      { kind: "waitForEvent" },
    ] as const;
    const blank = JSON.stringify({ $schema: workflow.$schema, steps: [] });
    expect({
      declared: refusedIn(text, kinds),
      blank: refusedIn(blank, alone),
    }).toStrictEqual({ declared: [], blank: [] });
  });
});

/** The ID of a Soul, told from others by `n`. */
const tm = (n: string) =>
  teammateIdSchema.parse(`tm_00000000-0000-4000-8000-00000000000${n}`);

describe("building a workflow from scratch", () => {
  it("asks a Soul by its ID, once declared for two steps, another for one of them, and none once no step does", () => {
    const blank = JSON.stringify({ $schema: workflow.$schema, steps: [] });
    const ada = { teammateId: tm("1"), name: "Ada" };
    const place = { ...topSteps, index: 0 };
    const choice = {
      kind: "teammate",
      teammate: ada,
      called: "Ask a Soul",
    } as const;
    const one = insertAction(blank, place, choice, i18n);
    const two = insertAction(one.source, place, choice, i18n);
    const apart = askSoul(two.source, two.id, {
      teammateId: tm("2"),
      name: "Max",
    });
    const bothMoved = askSoul(apart, one.id, {
      teammateId: tm("2"),
      name: "Max",
    });

    expect({
      problems: problems(one.source),
      step: at(one.source, "steps", 0),
      two: at(two.source, "bindings"),
      apart: at(apart, "bindings"),
      bothMoved: at(bothMoved, "bindings"),
      gone: at(deleteStep(one.source, one.pointer), "bindings"),
    }).toStrictEqual({
      problems: [],
      step: {
        id: "draft",
        type: "call",
        title: "Ask a Soul",
        teammate: "ada",
        action: "draft",
        args: {},
      },
      two: { teammates: { ada: { teammate: tm("1") } } },
      apart: {
        teammates: {
          ada: { teammate: tm("1") },
          max: { teammate: tm("2") },
        },
      },
      bothMoved: { teammates: { max: { teammate: tm("2") } } },
      gone: undefined,
    });
  });

  it("adds an app's action, a file and an App's function to a blank workflow with what each binds, once for two of the same, and takes both out together", () => {
    const blank = JSON.stringify(
      { $schema: workflow.$schema, steps: [] },
      null,
      2
    );
    const place = { ...topSteps, index: 0 };
    const add = (text: string, choice: Parameters<typeof insertAction>[2]) =>
      insertAction(text, place, choice, i18n);
    const send = {
      kind: "action",
      contract: "action/microsoft-365/abc",
      title: "Microsoft 365",
      action: "users.sendMail",
      called: "Sends a message from a mailbox",
      answersFile: false,
    } as const;
    const fetch = {
      ...send,
      contract: "action/microsoft-365/def",
      action: "users.messages.attachments.get",
      called: "Reads a file attachment of a message",
      answersFile: true,
    } as const;
    const save = {
      kind: "files",
      action: "write",
      called: "Save text as a file",
    } as const;
    const note = {
      kind: "function",
      app: "app-1",
      title: "Notes",
      function: "fn_1",
      path: "notes.create",
      called: "Notes create",
    } as const;
    const each = [send, fetch, save, note].map((choice) => add(blank, choice));
    const twice = add(add(blank, send).source, send);
    const both = add(add(blank, fetch).source, save);

    expect({
      problems: each.map(({ source: text }) => problems(text)),
      sent: documentOf(each[0]?.source ?? ""),
      function: at(each[3]?.source ?? "", "bindings"),
      twice: [at(twice.source, "bindings"), idsAt(twice.source, "steps")],
      files: [
        at(both.source, "bindings", "files"),
        at(both.source, "steps", 1, "into"),
        at(both.source, "steps", 0, "files"),
      ],
      gone: each.map((made) => deleteStep(made.source, made.pointer)),
      left: at(deleteStep(twice.source, "/steps/0"), "bindings"),
    }).toStrictEqual({
      problems: [[], [], [], []],
      sent: {
        $schema: workflow.$schema,
        steps: [
          {
            id: "sendMail",
            type: "call",
            title: "Sends a message from a mailbox",
            connection: "microsoft",
            action: "users.sendMail",
            args: {},
          },
        ],
        bindings: {
          connectors: {
            microsoft: { contract: send.contract, title: send.title },
          },
        },
      },
      function: {
        apps: { notes: { app: "app-1", functions: { fn_1: "notes.create" } } },
      },
      twice: [
        {
          connectors: {
            microsoft: { contract: send.contract, title: send.title },
          },
        },
        ["sendMail2", "sendMail"],
      ],
      files: [
        { runFiles: { contract: "grasp/files" } },
        "runFiles",
        "runFiles",
      ],
      gone: [blank, blank, blank, blank],
      left: {
        connectors: {
          microsoft: { contract: send.contract, title: send.title },
        },
      },
    });
  });

  it("gives a call the run's files once it attaches one, and none once it attaches none", () => {
    const start = insertAction(
      JSON.stringify({ $schema: workflow.$schema, steps: [] }),
      { ...topSteps, index: 0 },
      {
        kind: "action",
        contract: "action/mail/abc",
        title: "Mail",
        action: "send",
        called: "Send",
        answersFile: false,
      },
      i18n
    );
    const given = (text: string, args: unknown) =>
      withAttachedFiles(updateStep(text, "/steps/0", { args }), start.id);
    const attached = given(start.source, {
      attachments: [{ file: { $expr: "args.invoice.id" } }],
    });

    expect({
      from: at(attached, "steps", 0, "from"),
      files: at(attached, "bindings", "files"),
      taken: given(attached, {}),
      // Another app's own attachments are no files of the run.
      other: at(
        given(start.source, { attachments: [{ url: "https://a.test" }] }),
        "steps",
        0,
        "from"
      ),
    }).toStrictEqual({
      from: "runFiles",
      files: { runFiles: { contract: "grasp/files" } },
      taken: start.source,
      other: undefined,
    });
  });

  it("gives each Stop added or copied a label of its own, nested ones too, the copy handling its own failures as the first does", () => {
    const attempt = {
      id: "attempt",
      type: "try",
      try: [
        {
          id: "refuse",
          type: "raise",
          error: { code: "invoice.rejected", message: "Refused." },
        },
      ],
      catch: {
        code: "invoice.rejected",
        when: { $expr: "error.code === 'invoice.rejected'" },
        do: [
          {
            id: "giveUp",
            type: "raise",
            if: { $expr: 'error.code == "invoice.rejected"' },
            error: { code: "invoice.dropped", message: "Dropped." },
          },
          {
            id: "again",
            type: "try",
            try: [],
            catch: { do: [{ id: "rest", type: "wait", for: "1 minute" }] },
          },
        ],
      },
    };
    const start = JSON.stringify({
      $schema: "https://joingrasp.app/schemas/workflow.v1.json",
      steps: [attempt],
    });
    const stop = { kind: "raise" } as const;
    const one = insertAction(start, { ...topSteps, index: 1 }, stop, i18n);
    // A second one inside the try, and a copy of the first and of the try.
    const two = insertAction(
      one.source,
      { step: "/steps/0", path: "try", index: 1 },
      stop,
      i18n
    );
    const three = duplicateStep(two.source, "/steps/1");
    const four = duplicateStep(three.source, "/steps/0");
    const copy = stepRecordAt(four.source, four.pointer);

    expect({
      problems: [one, two, three, four].map(({ source: text }) =>
        problems(text)
      ),
      first: stepRecordAt(four.source, "/steps/0"),
      added: [one, two, three].map(
        (made) => stepRecordAt(made.source, made.pointer)?.error
      ),
      tries: at(four.source, "steps", 1, "try", 0, "error", "code"),
      caught: copy?.catch,
    }).toMatchObject({
      problems: [[], [], [], []],
      first: { try: [attempt.try[0], {}], catch: attempt.catch },
      added: [
        { code: "run.stopped" },
        { code: "run.stopped2" },
        { code: "run.stopped3" },
      ],
      tries: "invoice.rejected2",
      caught: {
        code: "invoice.rejected2",
        when: { $expr: 'error.code === "invoice.rejected2"' },
        do: [
          {
            if: { $expr: 'error.code == "invoice.rejected2"' },
            error: { code: "invoice.dropped2" },
          },
          { type: "try", catch: { do: [{ type: "wait" }] } },
        ],
      },
    });
  });

  it("keeps a new Stop out of a catch that waits for the usual label", () => {
    const text = JSON.stringify({
      steps: [
        {
          id: "a",
          type: "try",
          try: [],
          catch: { code: "run.stopped", do: [] },
        },
      ],
    });

    expect(stepFor(text, { kind: "raise" }, i18n)).toMatchObject({
      error: { code: "run.stopped2" },
    });
  });

  it("moves a branch together with its children and refuses to drop one into itself", () => {
    const moved = moveStep(source, "check", "guarded");
    expect(at(moved, "steps", 2)).toStrictEqual(workflow.steps[1]);
    expect(() => moveStep(moved, "check", "summary")).toThrow(StepEditError);
  });

  it("knows which steps never run, by what stops the run before them, each list on its own", () => {
    const steps = [
      stopAs("sometimes", "args.late"),
      waitAs("runs"),
      {
        id: "caught",
        type: "try",
        try: [stopAs("inTry"), waitAs("behindInTry")],
        catch: { do: [waitAs("handles")] },
      },
      {
        id: "oneWay",
        type: "if",
        condition: { $expr: "args.late" },
        then: [stopAs("yes")],
        else: [waitAs("no")],
      },
      {
        id: "bothWays",
        type: "if",
        condition: { $expr: "args.late" },
        then: [stopAs("yesToo")],
        else: [stopAs("noToo")],
      },
      { ...branch("behind", "true"), then: [waitAs("within")] },
    ];

    expect(
      [...neverRuns({ steps })].map(([id, { id: by }]) => [id, by])
    ).toStrictEqual([
      ["behindInTry", "inTry"],
      ["behind", "bothWays"],
      ["within", "bothWays"],
    ]);
  });

  it("tells a change that leaves a step behind a Stop from one that frees it, or leaves it where it was", () => {
    expect([
      strandedBy(listOf("a", "b", "stop"), listOf("a", "stop", "b"))?.id,
      strandedBy(listOf("a", "stop"), listOf("a", "stop", "b"))?.id,
      strandedBy(listOf("stop", "a", "b"), listOf("stop", "b", "a")),
      strandedBy(listOf("stop", "a", "b"), listOf("a", "stop", "b")),
      strandedBy(listOf("a", "stop", "b"), listOf("a", "b")),
    ]).toStrictEqual(["stop", "stop", undefined, undefined, undefined]);
  });

  it("tells a step newly left behind a branch each way of which stops from one behind a branch or a try that may go on", () => {
    const after = [waitAs("after")];
    const oneStops = routeOf([stopAs("yes")], [], after);
    const bothStop = routeOf([stopAs("yes")], [stopAs("no")], after);
    const caught = {
      id: "caught",
      type: "try",
      try: [stopAs("no")],
      catch: { do: [] },
    };

    expect([
      strandedBy(oneStops, bothStop)?.id,
      strandedBy(oneStops, routeOf([stopAs("yes")], [stopAs("no")], [])),
      strandedBy(
        oneStops,
        routeOf([stopAs("yes")], [stopAs("no", "x")], after)
      ),
      strandedBy(oneStops, routeOf([stopAs("yes")], [caught], after)),
      strandedBy(bothStop, bothStop),
    ]).toStrictEqual(["route", undefined, undefined, undefined, undefined]);
  });

  it("keeps a step after what it reads, itself or by a step in one of its ways, either being moved, and lets every other pass", () => {
    const text = JSON.stringify({
      $schema: "https://joingrasp.app/schemas/workflow.v1.json",
      bindings: { model: { contract: "grasp/model-step" } },
      steps: [
        reads("notes"),
        reads("budget"),
        reads("update", "notes"),
        {
          id: "large",
          type: "if",
          condition: { $expr: "true" },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [
            reads("thank"),
            reads("log", "budget"),
            reads("sign", "thank"),
          ],
        },
      ],
    });
    const order = (id: string, beside: string) => {
      const kept = keptInOrder(text, id, beside);
      return kept ?? problems(moveStep(text, id, beside));
    };

    expect({
      readerUp: order("update", "notes"),
      sourceDown: order("notes", "update"),
      past: order("notes", "large"),
      branchUp: order("large", "budget"),
      intoBranchSource: order("budget", "large"),
      within: order("sign", "thank"),
      free: [
        order("update", "budget"),
        order("budget", "notes"),
        order("notes", "budget"),
        order("large", "update"),
        order("log", "thank"),
      ],
    }).toStrictEqual({
      readerUp: { reader: "update", read: "notes" },
      sourceDown: { reader: "update", read: "notes" },
      past: { reader: "update", read: "notes" },
      branchUp: { reader: "log", read: "budget" },
      intoBranchSource: { reader: "log", read: "budget" },
      within: { reader: "sign", read: "thank" },
      free: [[], [], [], [], []],
    });
    expect(() => moveStep(text, "update", "notes")).toThrow(StepEditError);
    // No step outside reads one that another holds, so none keeps it in order.
    const outside = insertStep(
      text,
      { ...topSteps, index: 4 },
      reads("last", "log")
    );
    expect(problems(outside.source)).toMatchObject([
      { code: "workflow.unreadable" },
    ]);
    // By the order it makes: right after what it reads it goes, before it not.
    expect({
      after: keptInOrder(text, "update", "notes", "after"),
      before: keptInOrder(text, "update", "notes", "before"),
      there: moveStep(text, "budget", "notes", "after") === text,
    }).toStrictEqual({
      after: undefined,
      before: { reader: "update", read: "notes" },
      there: true,
    });
  });
});

/** A rule of a choice: its path named `name`, and what its No holds. */
const pathOf = (
  name: string,
  no: unknown[],
  more: Record<string, unknown> = {}
) => ({
  id: name.toLowerCase(),
  ...more,
  type: "if",
  case: name,
  condition: { $expr: `args.kind == "${name}"` },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [waitAs(`${name.toLowerCase()}Wait`)],
  else: no,
});

/** A path as `addPath` makes it. */
const newPath = (id: string, name: string, no: unknown[]) => ({
  id,
  type: "if",
  case: name,
  condition: { $expr: "false" },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: no,
});

/** A workflow of `steps` alone, which may ask what kind it is given. */
const choosing = (...steps: unknown[]) =>
  JSON.stringify({
    $schema: workflow.$schema,
    args: { kind: "object", fields: { kind: { kind: "string" } } },
    returns: { kind: "null" },
    result: null,
    steps,
  });

describe(addPath, () => {
  it("adds paths no run takes yet right before Otherwise, each named by its place and with an ID of its own", () => {
    const text = choosing(
      pathOf("Large", [pathOf("Small", [waitAs("other")])], {
        title: "Size",
        if: { $expr: "args.kind != null" },
      }),
      waitAs("after")
    );
    const one = addPath(text, "large", i18n);
    const two = addPath(one.source, "large", i18n);

    expect([one.id, two.id]).toStrictEqual(["path", "path2"]);
    expect(at(two.source, "steps")).toStrictEqual([
      pathOf(
        "Large",
        [
          pathOf("Small", [
            newPath("path", "Path 3", [
              newPath("path2", "Path 4", [waitAs("other")]),
            ]),
          ]),
        ],
        { title: "Size", if: { $expr: "args.kind != null" } }
      ),
      waitAs("after"),
    ]);
    expect(problems(two.source)).toStrictEqual([]);
  });

  it("makes a branch between Yes and No a choice under the name it had, both its ways kept, in the builder's language", () => {
    const { case: _case, ...yesNo } = pathOf("Large", [
      waitAs("one"),
      waitAs("two"),
    ]);
    const { else: _else, ...yesOnly } = yesNo;
    const builder = setupI18n({ locale: "nl", messages: { nl: dutch } });
    const added = addPath(choosing(yesNo), "large", i18n);

    expect(at(added.source, "steps", 0)).toStrictEqual({
      ...yesNo,
      title: "Large",
      case: "Yes",
      else: [newPath("path", "Path 2", [waitAs("one"), waitAs("two")])],
    });
    expect(problems(added.source)).toStrictEqual([]);
    expect(
      at(addPath(choosing(yesOnly), "large", builder).source, "steps", 0)
    ).toMatchObject({ case: "Ja", else: [{ id: "path", else: [] }] });
  });

  it("keeps a rule with a condition of its own, or with steps beside it, in the Otherwise", () => {
    const guarded = pathOf("Small", [], { if: { $expr: "true" } });
    for (const otherwise of [
      [guarded],
      [pathOf("Small", []), waitAs("beside")],
    ]) {
      const added = addPath(
        choosing(pathOf("Large", otherwise)),
        "large",
        i18n
      );
      expect(at(added.source, "steps", 0, "else")).toStrictEqual([
        newPath("path", "Path 2", otherwise),
      ]);
    }
  });

  it("refuses a step that doesn't branch, and one that is gone", () => {
    expect(() => addPath(source, "lookup", i18n)).toThrow(StepEditError);
    expect(() => addPath(source, "gone", i18n)).toThrow(StepEditError);
  });
});

/** The choice after the first step of `next`: each rule's ID with its path's name, rule and steps, then what Otherwise holds. */
const choiceIn = (next: string) => {
  const rules: unknown[] = [];
  let step = at(next, "steps", 1);
  while (isRecord(step) && step.type === "if") {
    const { else: no, ...rule } = step;
    rules.push(rule);
    step = Array.isArray(no) ? no[0] : undefined;
  }
  return [...rules, step];
};

describe(movePath, () => {
  const head = { title: "Size", if: { $expr: "args.kind != null" } };
  const text = choosing(
    waitAs("before"),
    pathOf(
      "Large",
      [pathOf("Medium", [pathOf("Small", [waitAs("other")])])],
      head
    ),
    waitAs("after")
  );
  /** Path `name` on the rule `id`. */
  const on = (id: string, name: string, more = {}) => {
    const { else: _else, ...rule } = pathOf(name, [], more);
    return { ...rule, id };
  };

  it("moves a path with its name, rule and steps, the choice's own ID, title and condition staying first and Otherwise last", () => {
    const moves = [
      [1, 2],
      [0, 2],
      [2, 0],
    ] as const;
    const moved = moves.map(([from, to]) => movePath(text, "large", from, to));

    expect(moved.map(choiceIn)).toStrictEqual([
      [
        on("large", "Large", head),
        on("small", "Small"),
        on("medium", "Medium"),
        waitAs("other"),
      ],
      [
        on("large", "Medium", head),
        on("small", "Small"),
        on("medium", "Large"),
        waitAs("other"),
      ],
      [
        on("large", "Small", head),
        on("small", "Large"),
        on("medium", "Medium"),
        waitAs("other"),
      ],
    ]);
    for (const next of moved) {
      expect(problems(next)).toStrictEqual([]);
      expect(idsAt(next, "steps")).toStrictEqual(["before", "large", "after"]);
    }
  });

  it("gives back the same workflow when a path is moved back", () => {
    const titled = choosing(
      pathOf("Large", [pathOf("Small", [], { title: "Little" })], head)
    );
    const back = movePath(movePath(titled, "large", 0, 1), "large", 1, 0);
    expect(documentOf(back)).toStrictEqual(documentOf(titled));
    expect(movePath(titled, "large", 1, 1)).toBe(titled);
  });

  it("refuses a place the choice doesn't have, a later path's own rule and a branch between Yes and No", () => {
    expect(() => movePath(text, "large", 0, 3)).toThrow(StepEditError);
    expect(() => movePath(text, "large", -1, 0)).toThrow(StepEditError);
    expect(() => movePath(text, "medium", 0, 1)).toThrow(StepEditError);
    expect(() => movePath(source, "check", 0, 0)).toThrow(StepEditError);
  });
});

/** An Ask AI step, which uses the model the workflow declares. */
const asks = (id: string) => ({
  id,
  type: "generate",
  prompt: "Sum it up",
  returns: { kind: "string" },
});

describe(deleteFirstPath, () => {
  const head = { title: "Size", if: { $expr: "args.kind != null" } };
  const reading = {
    id: "reader",
    type: "value",
    value: { $expr: "largeWait" },
  };
  const text = choosing(
    waitAs("before"),
    pathOf(
      "Large",
      [pathOf("Medium", [pathOf("Small", [waitAs("other")])])],
      head
    ),
    reading
  );
  const first = firstPathOf("large");

  it("puts the next path first under the choice's own ID, title and condition, the later ones and Otherwise as they were", () => {
    const made = deleteFirstPath(text, "large");

    expect(at(made, "steps")).toStrictEqual([
      waitAs("before"),
      {
        ...pathOf("Medium", [pathOf("Small", [waitAs("other")])], head),
        id: "large",
      },
      reading,
    ]);
  });

  it("drops what was declared for that path's steps alone, not what a path that stays uses", () => {
    const bindings = { model: { contract: "grasp/model-step" } };
    const withModel = (inLater: unknown[]) =>
      JSON.stringify({
        ...documentOf(
          choosing({
            ...pathOf("Large", [{ ...pathOf("Small", []), then: inLater }]),
            then: [asks("ask")],
          })
        ),
        bindings,
      });

    expect([
      documentOf(deleteFirstPath(withModel([]), "large")).bindings,
      documentOf(deleteFirstPath(withModel([asks("again")]), "large")).bindings,
    ]).toStrictEqual([undefined, bindings]);
  });

  it("goes with its own steps alone, whose readers alone would break, and only while it is the path that was seen", () => {
    const moved = movePath(text, "large", 0, 1);
    const later = updateStep(text, "/steps/1/else/0", { case: "Middle" });

    expect({
      path: stepIdsWithin(text, first),
      whole: stepIdsWithin(text, "large"),
      readers: referencingSteps(text, first),
      others: referencingSteps(moved, first),
    }).toStrictEqual({
      path: [first, "largeWait"],
      whole: [
        "large",
        "largeWait",
        "medium",
        "mediumWait",
        "small",
        "smallWait",
        "other",
      ],
      readers: ["reader"],
      others: [],
    });
    expect(() => {
      requireSameTarget(text, later, { id: first });
    }).not.toThrow();
    expect(() => {
      requireSameTarget(text, moved, { id: first });
    }).toThrow(StepEditError);
  });

  it("refuses the only path of a choice, a later path's rule and a branch between Yes and No", () => {
    const only = choosing(pathOf("Large", [waitAs("other")]));
    expect(() => deleteFirstPath(only, "large")).toThrow(StepEditError);
    expect(() => deleteFirstPath(text, "medium")).toThrow(StepEditError);
    expect(() => deleteFirstPath(source, "check")).toThrow(StepEditError);
  });
});
