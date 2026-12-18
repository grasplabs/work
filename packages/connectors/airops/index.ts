import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a paid workspace. Runs and answers use the workspace's tasks and
  // credits (its usage and billing pages), which its pages don't split by
  // tool.
  id: "airops",
  name: "AirOps",
  catalog: { category: "Marketing", tags: ["Content", "AI search"] },
  mcp: {
    url: "https://app.airops.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
