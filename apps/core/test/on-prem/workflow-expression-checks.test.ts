import { expressionTypeRequest } from "@grasp-os/workflow-schema/expression-scope";
import { describe, expect, it } from "vite-plus/test";

import {
  checked,
  eventWait,
  withEventWaits,
} from "../../../../packages/workflow-schema/test/fixtures.ts";
import { checkWorkflowExpressions } from "../../src/pages.ts";
import { onPrem } from "./builds-harness.ts";

describe("a workflow's expressions on-prem", () => {
  it("are type-checked on the sandbox host", async () => {
    const workflow = checked(
      withEventWaits(eventWait({ if: { $expr: 'args.who !== "Ada"' } }))
    );
    const { scope, expressions } = expressionTypeRequest(workflow, () => {});
    const typed = await checkWorkflowExpressions(
      onPrem,
      scope,
      expressions,
      "on-prem-expressions"
    );
    expect(typed.scope).toStrictEqual([]);
  }, 60_000);
});
