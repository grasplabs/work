import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US region's server. The EU region has its own, mcp-eu.craft.io, and
  // an entry holds one address.
  id: "craft-io",
  name: "Craft.io",
  catalog: {
    category: "Projects and tasks",
    tags: ["Product management"],
    region: "US",
  },
  mcp: { url: "https://mcp.craft.io/mcp", registration: "dcr" },
});
