import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A workspace starts read-only: a SmartSuite administrator sets MCP Access
  // to Read & Write before anything can be changed. Each person sets up
  // multi-factor authentication there first.
  id: "smartsuite",
  name: "SmartSuite",
  catalog: {
    category: "Projects and tasks",
    tags: ["Project management", "Databases"],
  },
  mcp: { url: "https://app.smartsuite.com/v1/mcp", registration: "dcr" },
});
