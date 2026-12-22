import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "simple-analytics",
  name: "Simple Analytics",
  catalog: { category: "Data and analytics" },
  mcp: { url: "https://mcp.simpleanalytics.com/mcp/v1", registration: "dcr" },
});
