import type { CatalogTool } from "@grasp-os/shared/connect";
import { describe, expect, it } from "vite-plus/test";

import {
  presetChoice,
  presetOf,
  sortTool,
  sortTools,
  startingChoice,
  withAll,
} from "./model.ts";

/** A made-up app's tool: read-only where its provider hints so. */
const toolOf = (
  action: string,
  readOnly: boolean,
  description: string | null = null
): CatalogTool => ({
  name: `ACME_${action}`,
  description,
  inputs: [],
  readOnly,
});

/**
 * A made-up app's tools: three that only read, one of them deprecated
 * besides; two that change things, one deprecated; two that take
 * something away.
 */
const tools: readonly CatalogTool[] = [
  toolOf("LIST_TASKS", true),
  toolOf("GET_TASK", true),
  toolOf("LIST_PROJECTS", true),
  toolOf(
    "LIST_USER_S_PROJECTS",
    true,
    "DEPRECATED: Use ACME_LIST_PROJECTS instead."
  ),
  toolOf("CREATE_TASK", false),
  toolOf("UPDATE_TASK", false),
  toolOf("ADD_TASK_NOTE", false, "Deprecated: use ACME_UPDATE_TASK."),
  toolOf("DELETE_TASK", false),
  toolOf("CANCEL_INVITATION", false),
];

const sorted = sortTools(tools, "acme");

const kindOf = (action: string) =>
  sortTool(toolOf(action, action.startsWith("LIST")), "acme").kind;

describe(sortTool, () => {
  it("sorts by the provider's hint, then by what the action does", () => {
    expect(kindOf("LIST_TASKS")).toBe("look");
    expect(kindOf("UPDATE_TASK")).toBe("change");
    expect(kindOf("CANCEL_INVITATION")).toBe("remove");
    expect(kindOf("REVOKE_USER_S_INVITATION")).toBe("remove");
  });

  it("keeps an apostrophe and spots a deprecated tool", () => {
    const tool = sorted.find(
      ({ tool: { name } }) => name === "ACME_LIST_USER_S_PROJECTS"
    );
    expect(tool?.name).toBe("List user's projects");
    expect(tool?.deprecated).toBeTruthy();
  });
});

describe("choices", () => {
  it("starts with every current tool that only reads, as Read", () => {
    const start = startingChoice(sorted);
    expect(start).toHaveLength(3);
    expect(start.every(({ read }) => read)).toBeTruthy();
    expect(presetOf(sorted, start)).toBe("look");
  });

  it("never turns on a write tool as Read", () => {
    const all = presetChoice(sorted, "all");
    const writes = all.filter(
      ({ name }) => tools.find((tool) => tool.name === name)?.readOnly !== true
    );
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every(({ read }) => !read)).toBeTruthy();
  });

  it("turns a group off and on again without the deprecated ones", () => {
    const off = withAll(startingChoice(sorted), sorted, false);
    expect(off).toStrictEqual([]);
    expect(withAll(off, sorted, true)).toHaveLength(7);
    expect(presetOf(sorted, withAll(off, sorted, true))).toBe("all");
  });
});
