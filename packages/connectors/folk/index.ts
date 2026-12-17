import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "folk",
  name: "folk",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: { url: "https://mcp.folk.app/mcp", registration: "dcr" },
});
