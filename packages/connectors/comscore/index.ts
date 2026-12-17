import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs Comscore's MCP Access subscription, beside one for its data. Its MCP
  // page doesn't say whether queries are metered, so none is named as free.
  id: "comscore",
  name: "Comscore",
  catalog: { category: "Data and analytics", tags: ["Audience data"] },
  mcp: {
    url: "https://mcp.comscore.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
