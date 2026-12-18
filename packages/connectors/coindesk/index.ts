import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Its sign-in page asks for the API key of the company's paid CoinDesk Data
  // plan. Its API docs limit calls by plan and don't say what a call costs, so
  // none is named as free.
  id: "coindesk",
  name: "CoinDesk",
  catalog: { category: "Finance and accounting", tags: ["Market data"] },
  mcp: {
    url: "https://mcp.coindesk.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
