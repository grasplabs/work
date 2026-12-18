import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a subscription with API access. Calls spend the same data credits
  // as its API (its MCP page).
  id: "similarweb",
  name: "Similarweb",
  catalog: { category: "Data and analytics", tags: ["Market research"] },
  mcp: {
    url: "https://mcp.similarweb.com/",
    registration: "dcr",
    paid: true,
  },
});
