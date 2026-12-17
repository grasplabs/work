import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads, and each request uses credits of the company's plan, by its
  // support page on credits.
  id: "twelve-data",
  name: "Twelve Data",
  catalog: { category: "Finance and accounting", tags: ["Market data"] },
  mcp: {
    url: "https://mcp.twelvedata.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
