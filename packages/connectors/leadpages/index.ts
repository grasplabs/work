import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // AI page building and URL imports use AI credits (its pricing page), and
  // its tool pages don't say whether calls do.
  id: "leadpages",
  name: "Leadpages",
  catalog: { category: "Marketing", tags: ["Landing pages"] },
  mcp: {
    url: "https://mcp.leadpages.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
