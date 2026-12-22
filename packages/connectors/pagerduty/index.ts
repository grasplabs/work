import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "pagerduty",
  name: "PagerDuty",
  catalog: { category: "Developer tools" },
  mcp: { url: "https://mcp.eu.pagerduty.com/mcp", registration: "dcr" },
});
