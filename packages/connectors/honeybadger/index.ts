import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US region's server. The EU region has its own, eu-mcp.honeybadger.io,
  // and an entry holds one address.
  id: "honeybadger",
  name: "Honeybadger",
  catalog: {
    category: "Developer tools",
    tags: ["Error monitoring"],
    region: "US",
  },
  mcp: { url: "https://mcp.honeybadger.io/mcp", registration: "dcr" },
});
