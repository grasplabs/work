import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a G2 subscription. One of its scopes unlocks companies with the
  // account's G2 Activate credits, and its docs don't say which tools spend
  // them, so none is named as free.
  id: "g2",
  name: "G2",
  catalog: { category: "Data and analytics" },
  mcp: {
    url: "https://mcp.g2.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
