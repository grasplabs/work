import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The US region's server; the EU region has its own, mcp.eu.newrelic.com. A
  // New Relic admin keeps New Relic MCP Server on, and each person's role
  // needs the right to read it. Its tool reference says most tools are
  // metered as compute, and doesn't say which aren't.
  id: "new-relic",
  name: "New Relic",
  catalog: {
    category: "Developer tools",
    tags: ["Observability"],
    region: "US",
  },
  mcp: {
    url: "https://mcp.newrelic.com/mcp/",
    registration: "dcr",
    paid: true,
  },
});
