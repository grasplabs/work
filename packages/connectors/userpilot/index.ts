import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Userpilot sells credits for its AI, and its pages don't say whether calls
  // use them.
  id: "userpilot",
  name: "Userpilot",
  domain: "userpilot.com",
  catalog: { category: "Data and analytics", tags: ["Product analytics"] },
  mcp: {
    url: "https://mcp.userpilot.io/mcp",
    registration: "dcr",
    paid: true,
  },
});
