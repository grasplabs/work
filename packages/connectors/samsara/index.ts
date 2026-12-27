import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US region's server. The EU and Canada have their own, and an entry
  // holds one address. Every call draws on the organization's AI credits
  // from 1 February 2027, and questions to Samsara Assistant do already, by
  // the help center's Samsara MCP page.
  id: "samsara",
  name: "Samsara",
  catalog: { category: "Other", tags: ["Fleet management"], region: "US" },
  mcp: {
    url: "https://mcp.samsara.com/v2/mcp",
    registration: "dcr",
    paid: true,
  },
});
