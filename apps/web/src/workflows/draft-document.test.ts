import { describe, expect, it } from "vite-plus/test";

import {
  pointerOf,
  StepEditError,
  documentOf,
  isStepId,
  newStepId,
  stepIdsOf,
  stepRecordAt,
} from "./draft-document.ts";
import { source } from "./workflow-edit-harness.ts";
import { stepIdsWithin } from "./workflow-edit.ts";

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

describe(stepRecordAt, () => {
  it("reads the step at a pointer, its ID included", () => {
    expect(stepRecordAt(source, "/steps/1/then/0")).toMatchObject({
      id: "summary",
      type: "generate",
    });
    expect(stepRecordAt(source, "/steps/1/then")).toBeUndefined();
    expect(stepRecordAt(source, "/bindings")).toBeUndefined();
    expect(stepRecordAt("nope", "/steps/0")).toBeUndefined();
  });
});

describe(pointerOf, () => {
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
