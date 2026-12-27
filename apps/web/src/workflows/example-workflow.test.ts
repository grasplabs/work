import { isRecord } from "@grasp-os/shared/json";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { conditionIn } from "./conditions.ts";
import { documentOf, pointerOf, stepRecordAt } from "./draft-document.ts";
import { givenFields, withEarlyEnds } from "./early-ends.ts";
import { exampleSource } from "./example-workflow.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { stepDataAt } from "./step-data.ts";
import { updateTop } from "./workflow-edit.ts";

const recordOf = (source: string, id: string) =>
  stepRecordAt(source, pointerOf(source, id));

describe("the example workflow", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("is ready to run, its checks on the approval shown as rules", () => {
    const source = exampleSource(i18n);
    const checked = checkWorkflow(documentOf(source));
    const asks = (id: string) => {
      const condition = recordOf(source, id)?.condition;
      return isRecord(condition) && typeof condition.$expr === "string"
        ? conditionIn(condition.$expr, stepDataAt(source, id))?.rules.map(
            ({ read }) => read?.op
          )
        : undefined;
    };

    expect({
      problems: checked.ok ? [] : checked.problems,
      asks: ["answerCheck", "approvalCheck"].map(asks),
    }).toStrictEqual({
      problems: [],
      asks: [["unanswered"], ["approved"]],
    });
  });

  it("gives no declined reply back, also once its End was changed", () => {
    const source = exampleSource(i18n);
    const { returns } = documentOf(source);
    const changed = withEarlyEnds(
      updateTop(source, {
        result: {
          reply: { $expr: "triage.reply" },
          message: { $expr: "args.message" },
        },
        returns: {
          kind: "object",
          fields: { ...givenFields(returns), message: { kind: "string" } },
        },
      }),
      source
    );

    expect(
      [source, changed].map((each) => recordOf(each, "declined")?.result)
    ).toStrictEqual([
      { reply: null },
      { reply: null, message: { $expr: "args.message" } },
    ]);
  });
});
