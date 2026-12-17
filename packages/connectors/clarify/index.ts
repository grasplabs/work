import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "clarify",
  name: "Clarify",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: { url: "https://api.clarify.ai/mcp", registration: "dcr" },
});
