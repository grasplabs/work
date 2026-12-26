import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US region's server. The EU region has its own, mcp.eu.nylas.com, and
  // an entry holds one address.
  id: "nylas",
  name: "Nylas",
  catalog: {
    category: "Email and calendar",
    tags: ["Email", "Calendar"],
    region: "US",
  },
  mcp: { url: "https://mcp.us.nylas.com/", registration: "dcr" },
});
