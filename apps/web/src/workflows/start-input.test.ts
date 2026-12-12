import { describe, expect, it } from "vite-plus/test";

import { inputSketchOf, startFieldsOf, startInputOf } from "./start-input.ts";

// A workflow's input schema as a start form, and what a filled-in form
// sends: plain fields only, everything else typed as JSON; what the
// schema needs is never sent missing or of the wrong kind.

const schema = {
  type: "object",
  properties: {
    who: { type: "string" },
    times: { type: "integer" },
    ratio: { type: "number" },
    urgent: { type: "boolean" },
    tone: { type: "string", enum: ["warm", "formal"] },
    note: { type: "string" },
    approver: { type: "string", "x-grasp-value": { kind: "person" } },
  },
  required: ["who", "times", "urgent", "tone", "approver"],
  additionalProperties: false,
};

describe("a workflow's input as a start form", () => {
  it("asks for each field of an object of text, numbers, yes or no, choices and people, as its schema says", () => {
    expect(startFieldsOf(schema)).toStrictEqual([
      { name: "who", required: true, kind: "text" },
      { name: "times", required: true, kind: "number", integer: true },
      { name: "ratio", required: false, kind: "number", integer: false },
      { name: "urgent", required: true, kind: "yes" },
      {
        name: "tone",
        required: true,
        kind: "choice",
        choices: ["warm", "formal"],
      },
      { name: "note", required: false, kind: "text" },
      { name: "approver", required: true, kind: "person" },
    ]);
  });

  it("leaves any other input to be typed as JSON", () => {
    expect({
      list: startFieldsOf({ type: "array", items: { type: "string" } }),
      nested: startFieldsOf({
        type: "object",
        properties: { address: { type: "object", properties: {} } },
      }),
      nullable: startFieldsOf({
        type: "object",
        properties: {
          who: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
      }),
      unread: startFieldsOf(null),
      // An object of nothing: a form with no fields, nothing to type.
      empty: startFieldsOf({ type: "object", properties: {}, required: [] }),
    }).toStrictEqual({
      list: undefined,
      nested: undefined,
      nullable: undefined,
      unread: undefined,
      empty: [],
    });
  });

  it("starts JSON typed by hand from the input's fields, each empty of its kind, and from nothing when it names none", () => {
    const sketch = inputSketchOf({
      type: "object",
      properties: {
        client: { type: "string" },
        documents: { type: "array", items: { type: "string" } },
        address: { type: "object", properties: {} },
        count: { type: "integer" },
        urgent: { type: "boolean" },
        either: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    });
    const value: unknown =
      sketch === undefined ? undefined : JSON.parse(sketch.json);
    expect({
      keys: sketch?.keys,
      value,
      none: inputSketchOf({ type: "object", properties: {} }),
      unread: inputSketchOf(null),
    }).toStrictEqual({
      keys: ["client", "documents", "address", "count", "urgent", "either"],
      value: {
        client: "",
        documents: [],
        address: {},
        count: 0,
        urgent: false,
        either: null,
      },
      none: undefined,
      unread: undefined,
    });
  });

  it("sends each value as its kind, and leaves out an optional field left empty", () => {
    const fields = startFieldsOf(schema) ?? [];

    expect(
      startInputOf(fields, {
        who: "",
        times: "3",
        ratio: "",
        urgent: true,
        tone: "warm",
        note: "",
        approver: "role:admin",
      })
    ).toStrictEqual({
      ok: true,
      input: {
        who: "",
        times: 3,
        urgent: true,
        tone: "warm",
        approver: "role:admin",
      },
    });
  });

  it("leaves out an optional yes or no never touched, so the workflow's default holds, and sends it unticked once it was ticked", () => {
    const fields =
      startFieldsOf({
        type: "object",
        properties: {
          notify: { type: "boolean" },
          urgent: { type: "boolean" },
        },
        required: ["urgent"],
        additionalProperties: false,
      }) ?? [];

    expect({
      untouched: startInputOf(fields, {}),
      unticked: startInputOf(fields, { notify: false }),
    }).toStrictEqual({
      untouched: { ok: true, input: { urgent: false } },
      unticked: { ok: true, input: { notify: false, urgent: false } },
    });
  });

  it("names the first field it can't send, and why", () => {
    const fields = startFieldsOf(schema) ?? [];
    const filled = {
      who: "Ada",
      times: "3",
      tone: "warm",
      approver: "person:ada",
    };

    expect({
      noTimes: startInputOf(fields, { ...filled, times: " " }),
      notNumber: startInputOf(fields, { ...filled, times: "three" }),
      notWhole: startInputOf(fields, { ...filled, times: "2.5" }),
      noChoice: startInputOf(fields, { ...filled, tone: "" }),
      badRatio: startInputOf(fields, { ...filled, ratio: "a lot" }),
      nobody: startInputOf(fields, { ...filled, approver: "" }),
    }).toStrictEqual({
      noTimes: { ok: false, field: "times", problem: "missing" },
      notNumber: { ok: false, field: "times", problem: "number" },
      notWhole: { ok: false, field: "times", problem: "integer" },
      noChoice: { ok: false, field: "tone", problem: "missing" },
      badRatio: { ok: false, field: "ratio", problem: "number" },
      nobody: { ok: false, field: "approver", problem: "missing" },
    });
  });
});
