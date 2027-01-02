import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

/* oxlint-disable unicorn/no-thenable -- an if step's list is its then */
import {
  pointerOf,
  StepEditError,
  documentOf,
  stepIdsOf,
  topSteps,
} from "./draft-document.ts";
import { exampleSource } from "./example-workflow.ts";
import { insertAction, stepFor } from "./insert-action.ts";
import {
  at,
  branch,
  idsAt,
  problems,
  source,
  workflow,
} from "./workflow-edit-harness.ts";
import {
  anchorOf,
  deleteStep,
  duplicateStep,
  insertAtOf,
  insertStep,
  keptInOrder,
  moveStep,
  stepIdsWithin,
  updateStep,
  updateTop,
} from "./workflow-edit.ts";

/** The keys of `value`, an object, in their order. */
const keysOf = (value: unknown): string[] =>
  typeof value === "object" && value !== null ? Object.keys(value) : [];

/** A step that sends mail replied to at `expression`. */
const sends = (expression: string) => ({
  id: "send",
  type: "call",
  connection: "mail",
  args: { replyTo: { $expr: expression } },
});

/** A step that finishes the run. */
const ends = (id: string) => ({ id, type: "end" });

/** A step that answers, and reads the answer of `read`, if given. */
const reads = (id: string, read?: string) => ({
  id,
  type: "generate",
  instructions: "Read it",
  input: read === undefined ? {} : { it: { $expr: `${read}.answer` } },
  returns: { kind: "object", fields: { answer: { kind: "string" } } },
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

describe(deleteStep, () => {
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

  it("copies the cursor source and every read of a repeated page", () => {
    const text = JSON.stringify({
      $schema: "x",
      steps: [
        {
          id: "outer",
          type: "forEach",
          items: { $expr: "args.items" },
          do: [
            { id: "seed", type: "value", value: 1 },
            {
              id: "pages",
              type: "repeat",
              initial: { $expr: "seed" },
              do: [{ id: "page", type: "value", value: { $expr: "current" } }],
              next: { $expr: "page.token" },
              until: { $expr: "page.done" },
              collect: { $expr: "page.items" },
            },
          ],
        },
      ],
    });
    const made = duplicateStep(text, "/steps/0").source;
    expect(at(made, "steps", 1, "do", 1)).toMatchObject({
      initial: { $expr: "seed2" },
      do: [{ id: "page2", value: { $expr: "current" } }],
      next: { $expr: "page2.token" },
      until: { $expr: "page2.done" },
      collect: { $expr: "page2.items" },
    });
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

describe("moving a step", () => {
  it("moves a branch together with its children and refuses to drop one into itself", () => {
    const moved = moveStep(source, "check", "guarded");
    expect(at(moved, "steps", 2)).toStrictEqual(workflow.steps[1]);
    expect(() => moveStep(moved, "check", "summary")).toThrow(StepEditError);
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
