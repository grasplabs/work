import { describe, expect, it } from "vite-plus/test";

import { workMap } from "./work-map.ts";

describe(workMap, () => {
  it("groups facts by kind, keeping the order they were said", () => {
    expect(
      workMap([
        { tag: "wait", text: "Waits for the manager’s sign-off" },
        { tag: "task", text: "Books supplier invoices" },
        { tag: "system", text: "Exact Online" },
        { tag: "step", text: "Checks the invoice against the order" },
        { tag: "wish", text: "Fewer reminders by hand" },
        { tag: "handoff", text: "Sends approved invoices to finance" },
      ])
    ).toStrictEqual([
      {
        part: "tasks",
        facts: [
          { tag: "task", text: "Books supplier invoices" },
          { tag: "step", text: "Checks the invoice against the order" },
        ],
      },
      { part: "tools", facts: [{ tag: "system", text: "Exact Online" }] },
      {
        part: "handoffs",
        facts: [{ tag: "handoff", text: "Sends approved invoices to finance" }],
      },
      {
        part: "bottlenecks",
        facts: [{ tag: "wait", text: "Waits for the manager’s sign-off" }],
      },
      {
        part: "wishes",
        facts: [{ tag: "wish", text: "Fewer reminders by hand" }],
      },
    ]);
  });

  it("shows nothing for an interview with no facts, or only blank ones", () => {
    expect(workMap([])).toStrictEqual([]);
    expect(workMap([{ tag: "rule", text: "  " }])).toStrictEqual([]);
  });
});
