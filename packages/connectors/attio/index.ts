import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "attio",
  name: "Attio",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: { url: "https://mcp.attio.com/mcp", registration: "dcr" },
});
