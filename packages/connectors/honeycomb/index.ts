import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US region's server; the EU region has its own, mcp.eu1.honeycomb.io.
  // A team owner turns on Honeycomb Intelligence first. Its pricing page
  // calls querying unlimited and names no charge for the server.
  id: "honeycomb",
  name: "Honeycomb",
  catalog: {
    category: "Developer tools",
    tags: ["Observability"],
    region: "US",
  },
  mcp: { url: "https://mcp.honeycomb.io/mcp", registration: "dcr" },
});
