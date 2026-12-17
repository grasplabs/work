import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "pipedrive",
  name: "Pipedrive",
  domain: "pipedrive.com",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: { url: "https://mcp.pipedrive.ai/mcp", registration: "dcr" },
});
