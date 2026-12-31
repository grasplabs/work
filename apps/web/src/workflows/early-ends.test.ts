/* oxlint-disable no-template-curly-in-string -- expressions, as a draft holds them */
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { documentOf, stepRecordAt } from "./draft-document.ts";
import { resultFor, unchosenIn, withEarlyEnds } from "./early-ends.ts";
import type { Renames } from "./early-ends.ts";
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

/** What End gives back changed to `result`, as its panel saves it, with the fields `renames` names renamed. */
const endChanged = (
  from: string,
  fields: { result?: unknown; returns?: unknown },
  renames?: Renames
): string => withEarlyEnds(updateTop(from, fields), from, undefined, renames);

/** The fields the workflow returns changed to `fields` (none: it returns nothing), as Edit fields saves them, each new name of `renames` with its old. */
const fieldsChanged = (
  from: string,
  fields?: Record<string, unknown>,
  renames: Record<string, string> = {}
): string => {
  const returns = fields === undefined ? undefined : objectOf(fields);
  const names = new Map(Object.entries(renames));
  return endChanged(
    from,
    { returns, result: resultFor(returns, documentOf(from), names) },
    names
  );
};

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
    const renamed = endChanged(
      own,
      {
        result: { customer: expr("args.customer"), outcome: expr("ask") },
        returns: objectOf({ customer: text, outcome: text }),
      },
      new Map([["outcome", "summary"]])
    );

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

  it("takes on fields added, renamed, retyped or removed in Edit fields, End's result made to fit, and returns nothing once none are left", () => {
    const own = updateStep(finished(source), finishAt, {
      result: {
        customer: expr("args.customer"),
        greeting: expr("`Hi ${args.customer}`"),
        tax: expr("args.amount * 0.21"),
        summary: "Too large",
      },
    });
    const edited = fieldsChanged(
      own,
      {
        customer: text,
        greeting: text,
        tax: text,
        outcome: text,
        note: { ...text, optional: true },
        priority: { kind: "enum", values: ["low", "high"] },
      },
      { outcome: "summary" }
    );
    const none = fieldsChanged(edited);

    expect({
      end: documentOf(edited).result,
      finish: resultIn(edited),
      problems: problemsOf(edited),
      none: [documentOf(none).result, resultIn(none), problemsOf(none)],
    }).toStrictEqual({
      end: {
        customer: expr("args.customer"),
        greeting: expr("`Hi ${args.customer}`"),
        tax: "",
        outcome: expr("ask"),
        note: expr("ask"),
        priority: "low",
      },
      finish: {
        customer: expr("args.customer"),
        greeting: expr("`Hi ${args.customer}`"),
        tax: expr("args.amount * 0.21"),
        outcome: "Too large",
        priority: "low",
      },
      problems: [],
      none: [undefined, undefined, []],
    });
  });

  it("keeps End worked out as a whole by a formula as its fields change, and each Finish step's own", () => {
    const own = updateStep(finished(source), finishAt, {
      result: { customer: expr("args.customer"), summary: "Too large" },
    });
    const whole = updateTop(own, { result: expr("args") });
    const edited = fieldsChanged(
      whole,
      { customer: text, outcome: text },
      { outcome: "summary" }
    );

    expect({
      end: documentOf(edited).result,
      finish: resultIn(edited),
    }).toStrictEqual({
      end: expr("args"),
      finish: { customer: expr("args.customer"), outcome: "Too large" },
    });
  });

  it("gives a renamed field its own value, never that of one removed beside it, and keeps one End leaves out", () => {
    const own = updateStep(finished(source), finishAt, {
      result: {
        customer: "Ada",
        greeting: "Hello",
        tax: 1,
        summary: "Too large",
        note: "Call first",
      },
    });
    // `greeting` goes, `tax` becomes `vat`, and `note`, which End leaves
    // out, becomes `remark`.
    const edited = fieldsChanged(
      updateTop(own, {
        result: {
          customer: expr("args.customer"),
          greeting: expr("`Hi ${args.customer}`"),
          tax: expr("args.amount * 0.21"),
          summary: expr("ask"),
        },
      }),
      {
        customer: text,
        vat: { kind: "number" },
        summary: text,
        remark: { ...text, optional: true },
      },
      { vat: "tax", remark: "note" }
    );

    expect({
      end: documentOf(edited).result,
      finish: resultIn(edited),
      problems: problemsOf(edited),
    }).toStrictEqual({
      end: {
        customer: expr("args.customer"),
        vat: expr("args.amount * 0.21"),
        summary: expr("ask"),
      },
      finish: {
        customer: "Ada",
        vat: 1,
        summary: "Too large",
        remark: "Call first",
      },
      problems: [],
    });
  });

  it("drops a value that no longer fits a field retyped or with fewer choices, a formula kept, and asks for it again", () => {
    const choices = { kind: "enum", values: ["low", "high"] };
    const from = fieldsChanged(finished(source), {
      tax: { kind: "number" },
      priority: choices,
      reason: text,
      tags: { kind: "array", item: text },
    });
    const own = updateStep(from, finishAt, {
      result: {
        tax: 3,
        priority: "low",
        reason: null,
        tags: ["vip"],
      },
    });
    const edited = fieldsChanged(own, {
      tax: text,
      priority: { ...choices, values: ["high"] },
      reason: text,
      tags: { kind: "array", item: { kind: "number" } },
    });
    const formula = fieldsChanged(
      updateStep(from, finishAt, {
        result: { tax: expr("args.amount"), priority: "high" },
      }),
      { tax: text, priority: choices, reason: text, tags: text }
    );

    expect({
      finish: resultIn(edited),
      unchosen: unchosenIn(resultIn(edited), documentOf(edited).returns),
      formula: resultIn(formula),
    }).toStrictEqual({
      finish: {},
      unchosen: ["tax", "priority", "reason", "tags"],
      // Those it never had take what End gives.
      formula: {
        tax: expr("args.amount"),
        priority: "high",
        reason: "",
        tags: "",
      },
    });
  });

  it("keeps partly filled nested objects and list items in a Finish step across unrelated changes", () => {
    const address = {
      kind: "object",
      fields: { street: text, city: text },
    };
    const withNested = updateTop(finished(source), {
      returns: {
        kind: "object",
        fields: {
          note: text,
          address,
          list: { kind: "array", item: address },
        },
      },
      result: {
        note: "end",
        address: { street: "Main", city: "Amsterdam" },
        list: [{ street: "Main", city: "Amsterdam" }],
      },
    });
    const partial = updateStep(withNested, finishAt, {
      result: {
        note: "x",
        address: { street: "typed" },
        list: [{ street: "one", city: "c" }, { street: "two" }],
      },
    });
    const updatedEnd = withEarlyEnds(
      updateTop(partial, {
        result: {
          note: "updated",
          address: { street: "Main", city: "Amsterdam" },
          list: [{ street: "Main", city: "Amsterdam" }],
        },
      }),
      partial
    );
    const addedField = fieldsChanged(partial, {
      note: text,
      address,
      list: { kind: "array", item: address },
      extra: text,
    });

    expect({
      unchanged: resultIn(withEarlyEnds(partial, partial)),
      updatedEnd: resultIn(updatedEnd),
      addedField: resultIn(addedField),
    }).toStrictEqual({
      unchanged: {
        note: "x",
        address: { street: "typed" },
        list: [{ street: "one", city: "c" }, { street: "two" }],
      },
      updatedEnd: {
        note: "x",
        address: { street: "typed" },
        list: [{ street: "one", city: "c" }, { street: "two" }],
      },
      addedField: {
        note: "x",
        address: { street: "typed" },
        list: [{ street: "one", city: "c" }, { street: "two" }],
        extra: "",
      },
    });
  });
});
