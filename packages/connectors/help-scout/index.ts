import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads, and only Help Scout's plans with API access have it.
  id: "help-scout",
  name: "Help Scout",
  domain: "helpscout.com",
  catalog: { category: "Support", tags: ["Help desk"] },
  mcp: { url: "https://mcp.helpscout.net/mcp", registration: "dcr" },
});
