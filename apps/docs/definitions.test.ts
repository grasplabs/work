import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import type { Code } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "vite-plus/test";

import { guidesDir } from "./agent-guides.ts";

// Every whole workflow a guide shows (a JSON block with a `$schema`),
// checked as Grasp checks one a person saves.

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

    expect(checked.ok ? [] : checked.problems).toStrictEqual([]);
  });
});
