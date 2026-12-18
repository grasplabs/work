import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Reads by default. In older workspaces an admin turns on creating and
  // editing studies.
  id: "lyssna",
  name: "Lyssna",
  catalog: { category: "Data and analytics", tags: ["User research"] },
  mcp: { url: "https://mcp.lyssna.com/mcp", registration: "dcr" },
});
