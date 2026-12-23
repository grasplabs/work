import { describe, expect, it } from "vite-plus/test";

import { chatPlanSchema, chatProposedPlanSchema } from "../src/chat.ts";

const app = { kind: "app", name: "Desk", does: "Lists open questions." };
const workflow = {
  kind: "workflow",
  name: "Reminders",
  does: "Reminds people of open questions.",
};
const markdown = "## What you'll get\n\nEvery open question.";

/** Whether a chat keeps a plan of `parts`, and whether `proposePlan` takes it. */
const taken = (parts: unknown[], words?: string) => {
  const plan = { parts, who: "Just me", markdown: words };
  return {
    kept: chatPlanSchema.safeParse(plan).success,
    proposed: chatProposedPlanSchema.safeParse(plan).success,
  };
};

describe("a plan's Markdown", () => {
  it("is an App's alone: proposed with every App, kept without only from before, and never with a workflow alone", () => {
    expect({
      app: taken([app], markdown),
      both: taken([app, workflow], markdown),
      workflow: taken([workflow]),
      appWithout: taken([app]),
      bothWithout: taken([app, workflow]),
      workflowWith: taken([workflow], markdown),
    }).toStrictEqual({
      app: { kept: true, proposed: true },
      both: { kept: true, proposed: true },
      workflow: { kept: true, proposed: true },
      appWithout: { kept: true, proposed: false },
      bothWithout: { kept: true, proposed: false },
      workflowWith: { kept: false, proposed: false },
    });
  });
});
