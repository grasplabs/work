import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "crunchbase",
  name: "Crunchbase",
  catalog: { category: "Data and analytics" },
  mcp: { url: "https://mcp.crunchbase.com/", registration: "dcr" },
});
