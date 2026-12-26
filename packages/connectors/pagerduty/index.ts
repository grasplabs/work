import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The EU service region's server; the US region has its own,
  // mcp.pagerduty.com/mcp. An account lives in one region alone and uses
  // that region's server.
  id: "pagerduty",
  name: "PagerDuty",
  catalog: { category: "Developer tools", region: "EU" },
  mcp: { url: "https://mcp.eu.pagerduty.com/mcp", registration: "dcr" },
});
