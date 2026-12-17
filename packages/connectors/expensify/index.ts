import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads, with one search tool.
  id: "expensify",
  name: "Expensify",
  catalog: { category: "Finance and accounting", tags: ["Expenses"] },
  mcp: { url: "https://www.expensify.com/mcp", registration: "dcr" },
});
