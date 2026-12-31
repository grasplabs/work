import { describe, expect, it } from "vite-plus/test";

import { chatPlanSchema } from "../src/chat-plans.ts";

const app = { kind: "app", name: "Desk", does: "Lists open questions." };
const workflow = {
  kind: "workflow",
  name: "Reminders",
  does: "Reminds people of open questions.",
};
const markdown = "## What you'll get\n\nEvery open question.";

/** Whether a plan of `parts` is one. */
const taken = (parts: unknown[], words?: string): boolean =>
  chatPlanSchema.safeParse({ parts, who: "Just me", markdown: words }).success;

describe("a plan's Markdown", () => {
  it("comes with every App, and never with a workflow alone", () => {
    expect({
      app: taken([app], markdown),
      both: taken([app, workflow], markdown),
      workflow: taken([workflow]),
      appWithout: taken([app]),
      bothWithout: taken([app, workflow]),
      workflowWith: taken([workflow], markdown),
    }).toStrictEqual({
      app: true,
      both: true,
      workflow: true,
      appWithout: false,
      bothWithout: false,
      workflowWith: false,
    });
  });
});
