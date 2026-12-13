/* oxlint-disable unicorn/no-thenable -- an if step's list is its then */
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { describe, expect, it } from "vite-plus/test";

import {
  StepEditError,
  anchorOf,
  callableMembers,
  loadExpressionParser,
  deleteStep,
  documentOf,
  duplicateStep,
  fieldReaders,
  insertAtOf,
  insertStep,
  isStepId,
  lackFor,
  newStepId,
  referencingSteps,
  requireSameTarget,
  stepFor,
  stepIdsOf,
  stepRecordAt,
  topSteps,
  updateStep,
  pointerOf,
  stepIdsWithin,
  updateTop,
  workflowResult,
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
      stepFor(source, { kind: "wait" })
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
      stepFor(empty, { kind: "generate" })
    );
    expect(first.pointer).toBe("/steps/0");
    const last = insertStep(
      first.source,
      { ...topSteps, index: 99 },
      stepFor(first.source, { kind: "generate" })
    );
    expect(last.pointer).toBe("/steps/1");
    expect(last.id).toBe("askAi2");
  });

  it("creates a missing else and a catch's missing steps", () => {
    const intoElse = insertStep(
      source,
      { step: "/steps/1", path: "else", index: 0 },
      stepFor(source, { kind: "raise" })
    );
    expect(intoElse.pointer).toBe("/steps/1/else/0");
    expect(at(intoElse.source, "steps", 1)).toMatchObject({
      else: [{ id: "stop", type: "raise" }],
    });
    const intoCatch = insertStep(
      source,
      { step: "/steps/2", path: "catch/do", index: 0 },
      stepFor(source, { kind: "wait" })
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
      stepFor(source, { kind: "wait" })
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
        stepFor(source, { kind: "wait" })
      )
    ).toThrow(StepEditError);
    expect(() =>
      insertStep(
        source,
        { step: "/steps/9", path: "then", index: 0 },
        stepFor(source, { kind: "wait" })
      )
    ).toThrow(StepEditError);
    expect(() =>
      insertStep(
        source,
        { step: "/steps/1", path: "__proto__", index: 0 },
        stepFor(source, { kind: "wait" })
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

describe("deleteStep and referencingSteps", () => {
  it("deletes a step with the steps it holds", () => {
    const next = deleteStep(source, "/steps/1");
    expect(idsAt(next, "steps")).toStrictEqual(["lookup", "guarded"]);
    expect(stepIdsOf(documentOf(deleteStep(source, "/steps/1")))).not.toContain(
      "summary"
    );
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

describe("the picker's steps", () => {
  it("makes every kind a draft can save and fill in", () => {
    expect(stepFor(source, { kind: "if" })).toStrictEqual({
      type: "if",
      condition: { $expr: "true" },
      then: [],
      else: [],
    });
    expect(stepFor(source, { kind: "try" })).toStrictEqual({
      type: "try",
      try: [],
      catch: { do: [] },
    });
    expect(stepFor(source, { kind: "decide" })).toMatchObject({
      decision: "approve",
      recipients: ["role:admin"],
    });
    expect(stepFor(source, { kind: "raise" })).toMatchObject({
      error: { code: "run.stopped", message: "The run stopped here." },
    });
    expect(
      stepFor(source, { kind: "connection", alias: "crm", action: "x.y" })
    ).toStrictEqual({
      type: "call",
      connection: "crm",
      action: "x.y",
      args: {},
    });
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
    expect(stepFor(waits, { kind: "waitForEvent" })).toMatchObject({
      events: "hook",
      eventType: "invoice.paid",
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

  it("makes, of every kind, a step the format's own check passes", () => {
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
    expect(
      kinds.flatMap((choice) => {
        const made = insertStep(
          text,
          { ...topSteps, index: 0 },
          stepFor(text, choice)
        );
        const checked = checkWorkflow(documentOf(made.source));
        return checked.ok ? [] : [[choice.kind, checked.problems]];
      })
    ).toStrictEqual([]);
  });
});
