import { describe, expect, it } from "vite-plus/test";

import { unmetNeeds } from "../src/chat-plans.ts";
import type { ChatPlanNeed } from "../src/chat-plans.ts";

const outlook: ChatPlanNeed = {
  source: "native",
  provider: "microsoft",
  name: "Outlook",
  parts: ["workflow"],
};
const tracker: ChatPlanNeed = {
  source: "connector",
  provider: "mcp_0123456789abcdef0123456789abcdef",
  name: "Tracker",
  parts: ["app", "workflow"],
};

describe("a plan's needs", () => {
  it("are met only by an active connection to the same app", () => {
    expect({
      met: unmetNeeds(
        [outlook, tracker],
        [
          { source: "native", provider: "microsoft", status: "active" },
          { source: "connector", provider: tracker.provider, status: "active" },
        ]
      ),
      otherSource: unmetNeeds(
        [outlook, tracker],
        [
          { source: "connector", provider: "microsoft", status: "active" },
          { source: "native", provider: tracker.provider, status: "active" },
        ]
      ),
      otherApp: unmetNeeds(
        [tracker],
        [{ source: "connector", provider: "linear", status: "active" }]
      ),
      inactive: unmetNeeds(
        [outlook, tracker],
        [
          { source: "native", provider: "microsoft", status: "needs_reauth" },
          {
            source: "connector",
            provider: tracker.provider,
            status: "disconnected",
          },
        ]
      ),
    }).toStrictEqual({
      met: [],
      otherSource: [outlook, tracker],
      otherApp: [tracker],
      inactive: [outlook, tracker],
    });
  });
});
