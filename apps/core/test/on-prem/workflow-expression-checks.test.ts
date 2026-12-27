import { expressionTypeRequest } from "@grasp-os/workflow-schema/expression-scope";
import { describe, expect, it } from "vite-plus/test";

import {
  checked,
  eventWait,
  withEventWaits,
} from "../../../../packages/workflow-schema/test/fixtures.ts";
import { checkWorkflowExpressions } from "../../src/apps/versions/builds.ts";
import { onPrem } from "./builds-harness.ts";

// A workflow's expressions, type-checked on the sandbox host this project
// starts (src/sandbox/platform-sandbox.ts), as a draft's check on-prem runs
// them: core's own Loader here throws if the check reaches for it.

describe("a workflow's expressions on-prem", () => {
  it("finds the expression that compares a string with a number on the sandbox host, and none in the one that reads as declared", async () => {
    const document = withEventWaits(
      eventWait({ if: { $expr: 'args.who !== "Ada"' } }),
      {
        id: "answer",
        type: "call",
        connection: "mail",
        action: "mail.send",
        if: { $expr: "args.who > 3" },
        args: { to: { $expr: "args.who" }, subject: "Re" },
      }
    );
    const workflow = checked(document);
    const { scope, expressions } = expressionTypeRequest(workflow, () => {});

    const typed = await checkWorkflowExpressions(
      onPrem,
      scope,
      expressions,
      "on-prem-expressions"
    );

    expect({
      scope: typed.scope,
      faulty: Object.entries(typed.expressions).flatMap(([pointer, errors]) =>
        errors.length > 0 ? [pointer] : []
      ),
    }).toStrictEqual({
      scope: [],
      faulty: [`/steps/${document.steps.length - 1}/if`],
    });
  }, 60_000);
});
