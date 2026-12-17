import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Uses no AI credits, by ClickUp's help pages. Each person has a daily
  // number of calls, set by the plan.
  id: "clickup",
  name: "ClickUp",
  catalog: { category: "Projects and tasks", tags: ["Task management"] },
  mcp: { url: "https://mcp.clickup.com/mcp", registration: "dcr" },
});
