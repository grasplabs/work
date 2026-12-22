import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "g2",
  name: "G2",
  catalog: { category: "Data and analytics" },
  mcp: { url: "https://mcp.g2.com/mcp", registration: "dcr" },
});
