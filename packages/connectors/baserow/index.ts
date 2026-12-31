import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Only automations spend Baserow's credits, one for each action a run
  // completes, by its page on automation credits. The sign-in grants only
  // tools that read until the person picks more.
  id: "baserow",
  name: "Baserow",
  catalog: { category: "Projects and tasks", tags: ["Databases"] },
  mcp: { url: "https://api.baserow.io/mcp", registration: "dcr" },
});
