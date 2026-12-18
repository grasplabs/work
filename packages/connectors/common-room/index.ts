import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A Common Room admin can turn MCP off for the whole company.
  id: "common-room",
  name: "Common Room",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: { url: "https://mcp.commonroom.io/mcp", registration: "dcr" },
});
