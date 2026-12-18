import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Someone turns on MCP for each service in the ClickHouse Cloud console
  // first. Its docs call every tool read-only, the two that take SQL
  // included: they run SELECT alone. Queries use metered compute, and no tool
  // is named as free.
  id: "clickhouse",
  name: "ClickHouse",
  catalog: { category: "Data and analytics", tags: ["Databases"] },
  mcp: {
    url: "https://mcp.clickhouse.cloud/mcp",
    registration: "dcr",
    paid: true,
  },
});
