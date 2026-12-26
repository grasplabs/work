/* oxlint-disable no-template-curly-in-string -- expressions, as a draft holds them */
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { documentOf, stepRecordAt } from "./draft-document.ts";
import { unchosenIn, withEarlyEnds } from "./early-ends.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { insertAction } from "./insert-action.ts";
import { updateStep, updateTop } from "./workflow-edit.ts";

// A step that finishes the run early gives back what End does: as it is
// added, and each time End changes, so the draft is always one core draws.

const expr = (source: string) => ({ $expr: source });
const objectOf = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});
const text = { kind: "string" };

const source = JSON.stringify({
  $schema: "https://joingrasp.app/schemas/workflow.v1.json",
  args: objectOf({ customer: text, amount: { kind: "number" } }),
  bindings: { model: { contract: "grasp/model-step" } },
  returns: objectOf({
    customer: text,
    greeting: text,
    tax: { kind: "number" },
    summary: text,
    note: { ...text, optional: true },
  }),
  result: {
    customer: expr("args.customer"),
    greeting: expr("`Hi ${args.customer}`"),
    tax: expr("args.amount * 0.21"),
    summary: expr("ask"),
    note: expr("ask"),
  },
  steps: [
    {
      id: "large",
      type: "if",
      condition: expr("args.amount > 500"),
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
    },
    {
      id: "ask",
      type: "generate",
      instructions: "Sum it up.",
      input: {},
      returns: text,
    },
  ],
});

const finishAt = "/steps/0/then/0";

/** `from` with a step on the branch's Yes that finishes the run. */
const finished = (from: string): string =>
  withEarlyEnds(
    insertAction(
      from,
      { step: "/steps/0", path: "then", index: 0 },
      { kind: "end" },
      i18n
    ).source
  );

const resultIn = (from: string): unknown =>
  stepRecordAt(from, finishAt)?.result;

/** What End gives back changed to `result`, as its panel saves it. */
const endChanged = (
  from: string,
  fields: { result?: unknown; returns?: unknown }
): string => withEarlyEnds(updateTop(from, fields), from);

/** The codes of what core's check says of `from`. */
const problemsOf = (from: string): string[] => {
  const checked = checkWorkflow(documentOf(from));
  return checked.ok ? [] : checked.problems.map(({ code }) => code);
};

describe("a step that finishes the run early", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("starts with what End gives where that can be read, the rest to choose, which core's check asks for", () => {
    const made = finished(source);
    const result = resultIn(made);

    expect({
      result,
      unchosen: unchosenIn(result, documentOf(made).returns),
      problems: problemsOf(made),
    }).toStrictEqual({
      result: {
        customer: expr("args.customer"),
        greeting: expr("`Hi ${args.customer}`"),
        tax: expr("args.amount * 0.21"),
      },
      unchosen: ["summary"],
      problems: ["end.missing_result"],
    });
  });

  it("gives nothing back where the workflow doesn't, and takes on what End comes to give, or stops giving", () => {
    const plain = finished(
      updateTop(source, { result: undefined, returns: undefined })
    );
    const given = endChanged(plain, {
      result: { answer: expr("ask"), who: expr("args.customer") },
      returns: objectOf({ answer: text, who: text }),
    });
    const none = endChanged(given, { result: undefined, returns: undefined });

    expect({
      plain: stepRecordAt(plain, finishAt),
      given: resultIn(given),
      none: none === plain,
      problems: [plain, given, none].map(problemsOf),
    }).toStrictEqual({
      plain: { id: "finish", type: "end" },
      given: { who: expr("args.customer") },
      none: true,
      problems: [[], ["end.missing_result"], []],
    });
  });

  it("takes a null for the value it is, and needs none for what may be left out", () => {
    const returns = objectOf({
      note: { ...text, optional: true },
      reason: { ...text, nullable: true },
      total: { kind: "number" },
    });

    expect({
      none: unchosenIn({}, returns),
      nulls: unchosenIn({ reason: null, total: 1 }, returns),
      whole: unchosenIn(expr("ask"), returns),
      single: [unchosenIn(undefined, text), unchosenIn(null, text)],
    }).toStrictEqual({
      none: ["reason", "total"],
      nulls: [],
      whole: [],
      single: [[""], []],
    });
  });

  it("keeps its own value as End renames a detail, and loses one End no longer gives", () => {
    const made = finished(source);
    const own = updateStep(made, finishAt, {
      result: { customer: expr("args.customer"), summary: "Too large" },
    });
    const renamed = endChanged(own, {
      result: { customer: expr("args.customer"), outcome: expr("ask") },
      returns: objectOf({ customer: text, outcome: text }),
    });

    expect({
      result: resultIn(renamed),
      problems: problemsOf(renamed),
      same: endChanged(renamed, {}) === renamed,
    }).toStrictEqual({
      result: { customer: expr("args.customer"), outcome: "Too large" },
      problems: [],
      same: true,
    });
  });
});
