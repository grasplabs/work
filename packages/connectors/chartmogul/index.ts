import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads. A ChartMogul admin can turn MCP off for the whole company.
  id: "chartmogul",
  name: "ChartMogul",
  catalog: {
    category: "Finance and accounting",
    tags: ["Subscription analytics"],
  },
  mcp: { url: "https://mcp.chartmogul.com/", registration: "dcr" },
});
