import { describe, expect, it } from "vite-plus/test";

import { StepEditError } from "./draft-document.ts";
import {
  fieldReaders,
  referencingSteps,
  requireSameTarget,
  workflowResult,
} from "./step-readers.ts";
import { branch, source } from "./workflow-edit-harness.ts";
import { updateStep, updateTop } from "./workflow-edit.ts";

describe(referencingSteps, () => {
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

describe(requireSameTarget, () => {
  it("protects a newly referenced collection when a save retries", () => {
    const loop = JSON.stringify({
      steps: [
        {
          id: "rows",
          type: "forEach",
          items: { $expr: "[1]" },
          do: [{ id: "copy", type: "value", value: { $expr: "item" } }],
          collect: { $expr: "copy" },
        },
      ],
    });
    const next = updateTop(loop, { result: { $expr: "rows" } });
    expect(referencingSteps(loop, "copy")).toStrictEqual(["rows"]);
    expect(() => {
      requireSameTarget(loop, next, { id: "rows", fields: ["collect"] });
    }).toThrow(StepEditError);
  });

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
});
