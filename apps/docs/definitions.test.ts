import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { expressionTypeRequest } from "@grasp-os/workflow-schema/expression-scope";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import type { Code } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "vite-plus/test";

import { expressionTypeCheck } from "../../packages/compiler/src/expression-types.ts";
import {
  kitTypesOf,
  typeCheck,
} from "../../packages/compiler/src/type-check.ts";
import { tsrsWasmModule } from "../../packages/compiler/tsrs-wasm/wasm.ts";
import { guidesDir } from "./agent-guides.ts";

// Every whole workflow a guide shows (a JSON block with a `$schema`),
// checked as Grasp checks one a person saves: its format, and the types of
// its expressions. What a connector's call answers is left untyped, as the
// contracts are a deployment's.
const tsrs = await tsrsWasmModule();

/** The whole workflows in the guides. */
const workflows = readdirSync(guidesDir).flatMap((file) =>
  fromMarkdown(readFileSync(path.join(guidesDir, file), "utf-8"))
    .children.filter(
      (node): node is Code => node.type === "code" && node.lang === "json"
    )
    .filter(({ value }) => value.includes(workflowSchemaUrl))
    .map(({ value }) => ({ file, source: value }))
);

describe("the workflows the guides show", () => {
  it("are found", () => {
    expect(workflows).not.toHaveLength(0);
  });

  it.each(workflows)("pass Grasp's own check, in $file", ({ source }) => {
    const checked = checkWorkflow(JSON.parse(source));

    if (!checked.ok) {
      throw new Error(JSON.stringify(checked.problems, null, 2));
    }
    const { scope, expressions } = expressionTypeRequest(
      checked.workflow,
      () => {}
    );
    const { request, checked: typed } = expressionTypeCheck(scope, expressions);

    const found = typed(
      request === undefined
        ? []
        : typeCheck(tsrs, kitTypesOf({}, {}), request).diagnostics
    );

    expect(
      [found.scope, ...Object.values(found.expressions)].flat()
    ).toStrictEqual([]);
  });
});
