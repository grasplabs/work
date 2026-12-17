import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Enrichments and functions spend the company's Clay credits. Its searches
  // are free, but Clay doesn't publish its tools' names. A Clay admin must
  // leave "Unknown" on under Allowed MCP clients.
  id: "clay",
  name: "Clay",
  catalog: { category: "CRM", tags: ["Sales intelligence"] },
  mcp: {
    url: "https://api.clay.com/v3/mcp",
    registration: "dcr",
    paid: true,
  },
});
