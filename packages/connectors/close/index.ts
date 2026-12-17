import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "close",
  name: "Close",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: { url: "https://mcp.close.com/mcp", registration: "dcr" },
});
