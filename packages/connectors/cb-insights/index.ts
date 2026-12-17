import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a CB Insights subscription. Its docs price data requests in credits
  // and don't say what its MCP tools cost, so none is named as free.
  id: "cb-insights",
  name: "CB Insights",
  catalog: { category: "Data and analytics", tags: ["Market research"] },
  mcp: {
    url: "https://mcp.cbinsights.com/",
    registration: "dcr",
    paid: true,
  },
});
