import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // PlanetScale's own address for insights alone. Its main server runs any
  // SQL on a database, which Grasp couldn't see inside.
  id: "planetscale",
  name: "PlanetScale",
  domain: "planetscale.com",
  catalog: { category: "Developer tools", tags: ["Databases"] },
  mcp: {
    url: "https://mcp.pscale.dev/mcp/planetscale-insights-only",
    registration: "dcr",
  },
});
