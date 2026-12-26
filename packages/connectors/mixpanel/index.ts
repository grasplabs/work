import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US region's server: the EU and India have their own, and an entry
  // holds one address. An organization admin turns MCP on for accounts from
  // before August 2026.
  id: "mixpanel",
  name: "Mixpanel",
  catalog: {
    category: "Data and analytics",
    tags: ["Product analytics"],
    region: "US",
  },
  mcp: { url: "https://mcp.mixpanel.com/mcp", registration: "dcr" },
});
