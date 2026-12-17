import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "richpanel",
  name: "Richpanel",
  catalog: { category: "Support", tags: ["Help desk"] },
  mcp: { url: "https://mcp.richpanel.com/mcp", registration: "dcr" },
});
